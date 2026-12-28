package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"scholar-agent-backend/internal/models"

	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
	"github.com/gin-gonic/gin"
)

type deadlineProbe struct {
	remaining time.Duration
}

func (p *deadlineProbe) Generate(ctx context.Context, _ []*schema.Message, _ ...model.Option) (*schema.Message, error) {
	deadline, _ := ctx.Deadline()
	p.remaining = time.Until(deadline)
	return schema.AssistantMessage("ok", nil), nil
}

func TestPublicModelLimits(t *testing.T) {
	probe := &deadlineProbe{}
	if _, err := newMeter(probe, 1).Generate(t.Context(), nil); err != nil || probe.remaining < 44*time.Second || probe.remaining > 45*time.Second {
		t.Fatalf("model deadline %s, err=%v", probe.remaining, err)
	}
}

func TestPublicModelProviderFields(t *testing.T) {
	for _, name := range []string{"qwen3.8-flash", "qwen-plus", "deepseek-v4.1-flash", "gpt-4o"} {
		t.Run(name, func(t *testing.T) {
			fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]any
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Error(err)
				}
				thinking, exists := body["enable_thinking"]
				if body["max_tokens"] != float64(3072) || body["model"] != name ||
					(name == "gpt-4o" && exists) || (name != "gpt-4o" && thinking != false) {
					t.Errorf("unexpected provider fields: tokens=%v thinking=%v present=%v", body["max_tokens"], thinking, exists)
				}
				fmt.Fprint(w, `{"choices":[{"message":{"role":"assistant","content":"ok"}}]}`)
			}))
			defer fake.Close()
			t.Setenv("OPENAI_API_KEY", "local-test-only")
			t.Setenv("OPENAI_BASE_URL", fake.URL+"/v1")
			t.Setenv("OPENAI_MODEL_NAME", name)
			if _, err := publicModel().Generate(t.Context(), []*schema.Message{schema.UserMessage("test")}, model.WithMaxTokens(9999)); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestPublicModelWiringAndOwnership(t *testing.T) {
	var calls atomic.Int32
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			MaxTokens int   `json:"max_tokens"`
			Thinking  *bool `json:"enable_thinking"`
			Messages  []struct {
				Role    string
				Content string
			} `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.MaxTokens != 3072 || body.Thinking == nil || *body.Thinking || r.URL.Path != "/v1/chat/completions" {
			t.Errorf("invalid provider contract %v %d %s", err, body.MaxTokens, r.URL.Path)
		}
		answer := "[CODE_EXECUTION_REQUIRED]"
		if calls.Add(1) == 1 {
			answer = `{"nodes":[{"ref":"note","type":"general_process","name":"整理","assigned_to":"general_agent"}]}`
		} else {
			if len(body.Messages) != 2 || body.Messages[0].Role != "system" || body.Messages[1].Content != "问答" {
				t.Error("expected single-turn public chat")
			} else {
				for _, fact := range []string{"403", "409", "PlanStore", "/execute", "3 次", "含首次", "历史离线意图分类评测", "自动回退", "单轮"} {
					if !strings.Contains(body.Messages[0].Content, fact) {
						t.Errorf("missing public fact %q", fact)
					}
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"index":0,"message":{"role":"assistant","content":%q},"finish_reason":"stop"}]}`, answer)
	}))
	defer fake.Close()
	t.Setenv("DEMO_MODE", "public_readonly")
	t.Setenv("DEMO_ACCESS_CODE", "")
	t.Setenv("OPENAI_API_KEY", "local-test-only")
	t.Setenv("OPENAI_BASE_URL", fake.URL+"/v1")
	t.Setenv("OPENAI_MODEL_NAME", "qwen-plus")
	t.Setenv("DEMO_DAILY_QUOTA", "2")
	r := gin.New()
	SetupRoutes(r)
	t.Setenv("OPENAI_API_KEY", "")
	demoRequest(t, r, "plan", `{"intent":"附件","attachments":["file"]}`, 403)
	w := demoRequest(t, r, "plan", `{"intent":"整理笔记"}`, 200)
	var created struct {
		Graph models.PlanGraph `json:"plan_graph"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil || created.Graph.PlanningSource != "llm" || created.Graph.OwnerID == "unsigned" {
		t.Fatal("invalid plan", err, w.Body.String())
	}
	cookies := w.Result().Cookies()
	demoRequest(t, r, "plans/"+created.Graph.ID, "", 403)
	demoRequest(t, r, "plans/"+created.Graph.ID, "", 200, cookies...)
	w = demoRequest(t, r, "plan", `{"intent":"完整复现论文 Attention Is All You Need"}`, 200, cookies...)
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil || created.Graph.Status != models.StatusAwaitingApproval || strings.Contains(w.Body.String(), "resource_probe") {
		t.Fatal("bad full plan", err)
	}
	path := "plans/" + created.Graph.ID
	demoRequest(t, r, path+"/approve", "{}", 200, cookies...)
	demoRequest(t, r, path+"/cancel", "{}", 200, cookies...)
	demoRequest(t, r, path+"/cancel", "{}", 200, cookies...)
	demoRequest(t, r, path+"/events", "", 200, cookies...)
	stream := demoRequest(t, r, path+"/stream", "", 200, cookies...)
	if stream.Header().Get("Cache-Control") != "private, no-store" {
		t.Error("public stream cache policy")
	}
	demoRequest(t, r, path+"/approve", "{}", 409, cookies...)
	demoRequest(t, r, "chat", `{"message":"问答"}`, 200, cookies...)
	demoRequest(t, r, "plan", `{"intent":"整理笔记"}`, 429, cookies...)
	demoRequest(t, r, "chat", `{"message":"问答"}`, 429, cookies...)
	if calls.Load() != 2 {
		t.Fatal("model quota violated")
	}
}

func TestTrustedProxyAndTimeouts(t *testing.T) {
	t.Setenv("DEMO_MODE", "public_readonly")
	t.Setenv("TRUSTED_PROXIES", "192.0.2.0/24")
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("LLM_API_KEY", "")
	t.Setenv("DEMO_ACCESS_CODE", "")
	r := gin.New()
	SetupRoutes(r)
	req := httptest.NewRequest("POST", "http://demo.test/api/chat", strings.NewReader(`{"message":"hi"}`))
	req.Header.Set("Origin", "https://demo.test")
	req.Header.Set("X-Forwarded-Proto", "https")
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != 503 || !w.Result().Cookies()[0].Secure {
		t.Fatalf("wrong proxy handling %d", w.Code)
	}
	s := HTTPServer(":0", r)
	if s.ReadHeaderTimeout != 10*time.Second || s.ReadTimeout != 30*time.Second || s.WriteTimeout != 60*time.Second {
		t.Fatal("public server timeouts")
	}
	t.Setenv("DEMO_MODE", "")
	if HTTPServer(":0", r).WriteTimeout != 5*time.Minute {
		t.Fatal("local SSE timeout")
	}
}

// A one-call mock quota makes retries and accidental refunds observable.
type planningReply struct {
	content string
	err     error
	calls   int
}

func (m *planningReply) Generate(context.Context, []*schema.Message, ...model.Option) (*schema.Message, error) {
	m.calls++
	if m.err != nil {
		return nil, m.err
	}
	return schema.AssistantMessage(m.content, nil), nil
}

func TestPublicFreePlanning(t *testing.T) {
	t.Setenv("DEMO_ACCESS_CODE", "")
	for _, tc := range []struct {
		name, output string
		err          error
		status       int
		want         string
	}{
		{"success", `{"nodes":[{"ref":"notes","type":"general_process","name":"整理笔记"}]}`, nil, 200, "llm"},
		{"bad JSON", `{"nodes":`, nil, 200, "template_fallback"},
		{"unknown dependency", `{"nodes":[{"ref":"a","dependencies":["missing"]}]}`, nil, 200, "template_fallback"},
		{"cycle", `{"nodes":[{"ref":"a","dependencies":["b"]},{"ref":"b","dependencies":["a"]}]}`, nil, 200, "template_fallback"},
		{"missing producer", `{"nodes":[{"ref":"a","required_artifacts":["unknown"]}]}`, nil, 200, "template_fallback"},
		{"timeout", "", context.DeadlineExceeded, 503, "DEMO_MODEL_ERROR"},
		{"provider error", "", fmt.Errorf("unavailable"), 503, "DEMO_MODEL_ERROR"},
		{"limit", "", errRate, 429, "DEMO_QUOTA"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := &planningReply{content: tc.output, err: tc.err}
			r := gin.New()
			registerDemo(r, newGuard(nil), newMeter(m, 1))
			const body = `{"intent":"整理笔记"}`
			w := demoRequest(t, r, "plan", body, tc.status)
			var result struct {
				Graph *models.PlanGraph `json:"plan_graph"`
				Code  string            `json:"code"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if tc.status == 200 {
				g := result.Graph
				if g == nil || g.PlanningSource != tc.want || len(g.Nodes) != 1 || g.Nodes[0].Type != "general_process" || len(g.Edges) != 0 || g.Meta.TotalNodes != 1 || g.Meta.ReadyNodes != 1 {
					t.Fatalf("invalid %s graph: %+v", tc.want, g)
				}
			} else if result.Code != tc.want || result.Graph != nil {
				t.Fatalf("unexpected error response: %+v", result)
			}
			if next := demoRequest(t, r, "plan", body, 429); !strings.Contains(next.Body.String(), "DEMO_QUOTA") || m.calls != 1 {
				t.Fatalf("expected exactly one charged call, got %d", m.calls)
			}
		})
	}
}

func TestPublicPaperSummary(t *testing.T) {
	t.Setenv("DEMO_ACCESS_CODE", "")
	m := &planningReply{err: context.DeadlineExceeded}
	r := gin.New()
	registerDemo(r, newGuard(nil), newMeter(m, 1))
	for _, raw := range []string{"总结论文《LoRA》 arXiv:2106.09685", "Explain this paper arXiv:2106.09685", "概括 arXiv:2106.09685 的贡献与局限"} {
		w := demoRequest(t, r, "plan", fmt.Sprintf(`{"intent":%q}`, raw), 200)
		var response struct {
			Plan   models.PlanGraph     `json:"plan_graph"`
			Intent models.IntentContext `json:"intent_context"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		g := response.Plan
		if m.calls != 0 || g.PlanningSource != "template" || g.IntentType != "General" || response.Intent.Entities["paper_arxiv_id"] != "2106.09685" || len(g.Nodes) != 4 || g.Nodes[3].Type != "paper_summary" {
			t.Fatalf("expected General paper summary without model calls, got %s %s, %d calls", g.IntentType, g.PlanningSource, m.calls)
		}
	}
}
