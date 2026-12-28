package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"scholar-agent-backend/internal/models"
	"scholar-agent-backend/internal/store"

	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
	"github.com/gin-gonic/gin"
)

func demoRouter(t *testing.T, code string) *gin.Engine {
	t.Helper()
	t.Setenv("DEMO_MODE", "public_readonly")
	t.Setenv("DEMO_ACCESS_CODE", code)
	t.Setenv("OPENAI_API_KEY", "your-api-key")
	t.Setenv("LLM_API_KEY", "")
	t.Setenv("API_AUTH_TOKEN", "fixture")
	t.Setenv("PLAN_STORE_PATH", t.TempDir()+"/plans.json")
	t.Setenv("CORS_ALLOWED_ORIGINS", "*")
	t.Setenv("TRUSTED_PROXIES", "")
	sandbox := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { t.Error("contacted sandbox") }))
	t.Cleanup(sandbox.Close)
	t.Setenv("SANDBOX_URL", sandbox.URL)
	r := gin.New()
	SetupRoutes(r)
	return r
}

func demoRequest(t *testing.T, r http.Handler, path, body string, status int, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	t.Helper()
	method := "GET"
	if body != "" {
		method = "POST"
	}
	req := httptest.NewRequest(method, "http://demo.test/api/"+path, strings.NewReader(body))
	req.Header.Set("Origin", "http://demo.test")
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	req.Header.Set("X-User-Id", "unsigned")
	for _, c := range cookies {
		req.AddCookie(c)
	}
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != status {
		t.Fatalf("%s got %d want %d %.200s", path, w.Code, status, w.Body.String())
	}
	return w
}

func TestPublicIsolation(t *testing.T) {
	r := demoRouter(t, "")
	boot := demoRequest(t, r, "demo/bootstrap", "", 200)
	if !strings.Contains(boot.Body.String(), `"live_llm_enabled":false`) || strings.Count(boot.Body.String(), `"capture_status":"captured"`) != 3 ||
		strings.Contains(boot.Body.String(), `"plan":`) || strings.Contains(boot.Body.String(), `"events":`) {
		t.Fatal(boot.Body.String())
	}
	for _, id := range []string{"attention", "debug", "benchmark"} {
		body := demoRequest(t, r, "demo/cases/"+id, "", 200).Body.String()
		var detail struct {
			Plan   models.PlanGraph
			Events []models.PlanEvent
		}
		if json.Unmarshal([]byte(body), &detail) != nil || detail.Plan.ID == "" || len(detail.Events) == 0 {
			t.Fatalf("%s missing snapshot", id)
		}
	}
	demoRequest(t, r, "demo/cases/unknown", "", 404)
	demoRequest(t, r, "health", "", 200)
	demoRequest(t, r, "hello", "", 404)
	for _, p := range []string{"execute", "uploads", "uploads/a/content", "pdf-proxy", "plans/a/execute", "plans/a/tasks/t/retry", "plans/a/tasks/t/reassign", "plan"} {
		body := "{}"
		if p == "pdf-proxy" || strings.HasSuffix(p, "content") {
			body = ""
		}
		if p == "plan" {
			body = `{"intent":"复现","attachments":["x"]}`
		}
		w := demoRequest(t, r, p, body, 403)
		if !strings.Contains(w.Body.String(), "DEMO_READONLY_BLOCKED") {
			t.Fatal(w.Body.String())
		}
	}
	demoRequest(t, r, "plan", `{"attachments":["file"]}`, 403)
	demoRequest(t, r, "plan", `{"intent":"完整复现论文"}`, 503)
	for i := 0; i < 9; i++ {
		demoRequest(t, r, "chat", `{"message":"测试"}`, 503)
	}
	demoRequest(t, r, "chat", `{"message":"测试"}`, 429)
	if _, err := os.Stat(os.Getenv("PLAN_STORE_PATH")); !os.IsNotExist(err) {
		t.Fatal("unexpected plan file")
	}
}

func TestPublicAccess(t *testing.T) {
	r := demoRouter(t, "fixture")
	demoRequest(t, r, "health", "", 200)
	demoRequest(t, r, "demo/bootstrap", "", 200)
	demoRequest(t, r, "demo/cases/attention", "", 200)
	demoRequest(t, r, "chat", `{"message":"测试"}`, 401)
	w := demoRequest(t, r, "demo/unlock", `{"code":"fixture"}`, 200)
	cookies := w.Result().Cookies()
	if len(cookies) != 2 {
		t.Fatalf("cookie count %d", len(cookies))
	}
	for _, c := range cookies {
		if !c.HttpOnly || c.Value == "unsigned" {
			t.Fatal("unsigned cookie")
		}
	}
	demoRequest(t, r, "chat", `{"message":"测试"}`, 503, cookies...)
	cookies[0].Value += "x"
	demoRequest(t, r, "chat", `{"message":"测试"}`, 401, cookies...)
	for i := 0; i < 4; i++ {
		demoRequest(t, r, "demo/unlock", `{"code":"wrong"}`, 401)
	}
	demoRequest(t, r, "demo/unlock", `{"code":"wrong"}`, 429)
}

func TestPublicBodyOrigin(t *testing.T) {
	r := demoRouter(t, "")
	for _, test := range []struct {
		origin, ctype string
		status        int
	}{{"https://elsewhere.test", "application/json", 403}, {"https://demo.test", "application/json", 403}, {"http://demo.test", "text/plain", 415}} {
		req := httptest.NewRequest("POST", "http://demo.test/api/chat", strings.NewReader("{}"))
		req.Header.Set("Origin", test.origin)
		req.Header.Set("Content-Type", test.ctype)
		req.Header.Set("X-Forwarded-Proto", "https")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)
		if w.Code != test.status {
			t.Fatalf("origin %s status %d", test.origin, w.Code)
		}
	}
	demoRequest(t, r, "demo/unlock", strings.Repeat(" ", 1025), 413)
	demoRequest(t, r, "chat", strings.Repeat(" ", 65537), 413)
	demoRequest(t, r, "plan", fmt.Sprintf(`{"intent":"%s"}`, strings.Repeat("中", 2001)), 400)
}

func TestPublicCancellationAndReplay(t *testing.T) {
	s := store.NewMemoryPlanStore()
	if err := s.SavePlan(&models.PlanGraph{ID: "p", Status: models.StatusAwaitingApproval, Approval: models.ApprovalState{Required: true}, Nodes: []*models.TaskNode{{Status: models.StatusCompleted}, {Status: models.StatusPending}}}); err != nil {
		t.Fatal(err)
	}
	if err := s.AppendEvent("p", models.PlanEvent{PlanID: "p", EventType: "test_replay_only"}); err != nil {
		t.Fatal(err)
	}
	r := gin.New()
	rt := newPlanRuntime(nil, s, nil, nil)
	rt.public = true
	rt.register(r.Group("/api"))
	w := demoRequest(t, r, "plans/p/stream", "", 200)
	if !strings.Contains(w.Body.String(), "test_replay_only") {
		t.Fatal("missing replay")
	}
	demoRequest(t, r, "plans/p/cancel", "{}", 200)
	demoRequest(t, r, "plans/p/approve", "{}", 409)
	p, _ := s.GetPlan("p")
	if p.Status != models.StatusCanceled || p.Nodes[0].Status != models.StatusCompleted || p.Nodes[1].Status != models.StatusCanceled {
		t.Fatal(p)
	}
}

func TestFullModeGovernance(t *testing.T) {
	t.Setenv("REQUIRE_PLAN_APPROVAL", "")
	for _, test := range []struct {
		intent string
		full   bool
	}{{"完整复现论文", true}, {"复现论文，采用 full", true}, {"复现论文，不要跑 WMT14 完整训练", false},
		{"复现论文，使用全量模式", true}, {"复现论文，请勿跑 WMT14 完整训练", false},
		{"Run a full reproduction of Attention Is All You Need", true}} {
		ctx := buildRuleIntentContext(test.intent)
		if ctx.IntentType != "Paper_Reproduction" || (ctx.Constraints["reproduction_mode"] == "full") != test.full {
			t.Errorf("wrong route %q: %s %v", test.intent, ctx.IntentType, ctx.Constraints)
		}
		p := &models.PlanGraph{}
		configurePlanGovernance(p, ctx, "u", "s")
		if shouldClarifyPaperReproductionMode(test.intent) != test.full || (p.Status == models.StatusAwaitingApproval) != test.full {
			t.Errorf("%s got %s", test.intent, p.Status)
		}
	}
}

type blockingChat struct {
	started chan struct{}
	release chan struct{}
	calls   atomic.Int32
}

func (m *blockingChat) Generate(ctx context.Context, _ []*schema.Message, _ ...model.Option) (*schema.Message, error) {
	m.calls.Add(1)
	m.started <- struct{}{}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-m.release:
		return schema.AssistantMessage("ok", nil), nil
	}
}

func TestPublicMeter(t *testing.T) {
	fake := &blockingChat{started: make(chan struct{}, 6), release: make(chan struct{})}
	meter := newMeter(fake, 5)
	done := make(chan error, 4)
	for i := 0; i < 4; i++ {
		go func() { _, err := meter.Generate(t.Context(), nil); done <- err }()
	}
	for i := 0; i < 4; i++ {
		select {
		case <-fake.started:
		case <-time.After(2 * time.Second):
			t.Fatal("network serialized")
		}
	}
	if _, err := meter.Generate(t.Context(), nil); !errors.Is(err, errRate) {
		t.Fatal(err)
	}
	close(fake.release)
	for i := 0; i < 4; i++ {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	if _, err := meter.Generate(t.Context(), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := meter.Generate(t.Context(), nil); !errors.Is(err, errRate) || fake.calls.Load() != 5 {
		t.Fatal("daily limit")
	}
}

func TestPublicCacheBoundary(t *testing.T) {
	r := demoRouter(t, "")
	boot := demoRequest(t, r, "demo/bootstrap", "", 200)
	if strings.Contains(boot.Body.String(), "review_notes") || len(boot.Result().Cookies()) == 0 {
		t.Error("bootstrap boundary")
	}
	for _, w := range []*httptest.ResponseRecorder{
		boot, demoRequest(t, r, "health", "", 200), demoRequest(t, r, "demo/cases/bad", "", 404),
		demoRequest(t, r, "execute", "{}", 403), demoRequest(t, r, "unknown", "", 404),
	} {
		if w.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("%d dynamic cache %q", w.Code, w.Header().Get("Cache-Control"))
		}
	}
	for _, id := range []string{"attention", "debug", "benchmark"} {
		path := "http://demo.test/api/demo/cases/" + id
		tag := ""
		for _, status := range []int{200, 304} {
			req := httptest.NewRequest("GET", path, nil)
			req.Header.Set("Origin", "http://demo.test")
			if tag != "" {
				req.Header.Set("If-None-Match", tag)
			}
			w := httptest.NewRecorder()
			r.ServeHTTP(w, req)
			h := w.Header()
			if w.Code != status || h.Get("Cache-Control") != "public, max-age=3600" || h.Get("ETag") == "" ||
				h.Get("Set-Cookie") != "" || h.Get("Vary") != "Accept-Encoding" || h.Get("Access-Control-Allow-Origin") != "" {
				t.Errorf("bad static headers %s %d, cache %q", id, w.Code, h.Get("Cache-Control"))
			}
			if tag != "" && (tag != h.Get("ETag") || w.Body.Len() != 0) {
				t.Error("invalid revalidation")
			}
			tag = h.Get("ETag")
		}
	}
}

func TestSnapshotDevelopmentOrigin(t *testing.T) {
	t.Setenv("CORS_ALLOWED_ORIGINS", "http://localhost:5173")
	r := gin.New()
	registerDemo(r, newGuard(nil), nil)
	req := httptest.NewRequest("GET", "http://localhost:8080/api/demo/cases/debug", nil)
	req.Header.Set("Origin", "http://localhost:5173")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)
	if w.Code != 200 || w.Header().Get("Access-Control-Allow-Origin") != "http://localhost:5173" || w.Header().Get("Set-Cookie") != "" {
		t.Fatal("credential-free development fetch")
	}
}
