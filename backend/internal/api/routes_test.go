package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"scholar-agent-backend/internal/models"

	"github.com/gin-gonic/gin"
)

func TestSurveyRoutingAndApproval(t *testing.T) {
	t.Setenv("REQUIRE_PLAN_APPROVAL", "")
	for raw, want := range map[string]string{
		"Explain this paper on constraints":       "General",
		"Summarize the paper and run":             "Paper_Reproduction",
		"只总结这篇论文的结论":                              "General",
		"解释 arXiv:1706.03762 的方法":                 "General",
		"Summarize this paper":                    "General",
		"先总结论文，再复现":                               "Paper_Reproduction",
		"解释论文并运行代码":                               "Paper_Reproduction",
		"总结论文后跑实验":                                "Paper_Reproduction",
		"总结论文并消融":                                 "Paper_Reproduction",
		"解释论文，使用 full 模式":                         "Paper_Reproduction",
		"Explain the paper and run an experiment": "Paper_Reproduction",
		"先做文献调研，再运行 Python 验证结论":                  "Code_Execution",
		"无需编写新代码，运行已有脚本":                          "Code_Execution",
		"完整复现论文，无需编写新代码":                          "Paper_Reproduction",
		"对比两框架性能，无需编写代码，使用现有 Benchmark":           "Framework_Evaluation",
		"请制定一份科研文献调研计划，对比 BM25 稀疏检索与双编码器稠密检索的原理、适用场景和局限，最后汇总为对照表。只调研文献，无需编写或运行代码。": "General",
		"只做论文调研，对比方法，不需要执行代码":        "General",
		"文献调研，对比两种方法，无需编写新代码":        "Framework_Evaluation",
		"文献调研，无需运行代码，但请执行已有脚本":       "Code_Execution",
		"先运行 Python，再做方法调研，无需执行代码":   "Code_Execution",
		"方法调研，无需运行代码，使用现有 Benchmark": "Framework_Evaluation",
		"文献调研，完整复现论文，无需运行代码":         "Paper_Reproduction",
		"论文调研，采用 full 模式，无需运行代码":     "Paper_Reproduction",
		"文献调研，无需运行代码，再跑一遍现有脚本":       "Code_Execution",
		"文献调研，开展消融，无需运行代码":           "Paper_Reproduction",
		"方法调研，全量训练，无需运行代码":           "Paper_Reproduction",
	} {
		ctx := buildRuleIntentContext(raw)
		if ctx.IntentType != want {
			t.Errorf("%q: got %s, want %s", raw, ctx.IntentType, want)
		}
		if strings.Contains(raw, "完整复现") || strings.Contains(raw, "全量训练") || strings.Contains(raw, "full") {
			plan := &models.PlanGraph{}
			configurePlanGovernance(plan, ctx, "u", "s")
			if ctx.Constraints["reproduction_mode"] != "full" || plan.Status != models.StatusAwaitingApproval {
				t.Errorf("%q lost full approval: %v %s", raw, ctx.Constraints, plan.Status)
			}
		}
	}
}

func TestCORSMiddlewareAllowsIdentityHeadersWithCredentials(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.Use(CORSMiddleware())
	router.OPTIONS("/api/plan", func(c *gin.Context) { c.Status(http.StatusNoContent) })

	request := httptest.NewRequest(http.MethodOptions, "/api/plan", nil)
	request.Header.Set("Origin", "http://localhost:5173")
	request.Header.Set("Access-Control-Request-Headers", "content-type,x-user-id,x-session-id")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)

	if response.Code != http.StatusNoContent {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:5173" {
		t.Fatalf("allow origin=%q", got)
	}
	allowHeaders := response.Header().Get("Access-Control-Allow-Headers")
	for _, header := range []string{"X-User-Id", "X-Session-Id"} {
		if !strings.Contains(allowHeaders, header) {
			t.Fatalf("missing %s in Access-Control-Allow-Headers=%q", header, allowHeaders)
		}
	}
	if got := response.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
		t.Fatalf("allow credentials=%q", got)
	}
}

func TestCORSMiddlewareRejectsUnknownOrigin(t *testing.T) {
	t.Setenv("CORS_ALLOWED_ORIGINS", "https://trusted.example")
	router := gin.New()
	router.Use(CORSMiddleware())
	router.OPTIONS("/api/plan", func(c *gin.Context) { c.Status(http.StatusNoContent) })

	request := httptest.NewRequest(http.MethodOptions, "/api/plan", nil)
	request.Header.Set("Origin", "https://untrusted.example")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)

	if response.Code != http.StatusForbidden {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if got := response.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Fatalf("unexpected allow origin=%q", got)
	}
}

func TestAPIAuthMiddlewareRequiresConfiguredBearerToken(t *testing.T) {
	t.Setenv("API_AUTH_TOKEN", "deployment-secret")
	router := gin.New()
	router.Use(APIAuthMiddleware())
	router.GET("/api/private", func(c *gin.Context) { c.Status(http.StatusNoContent) })

	unauthorized := httptest.NewRecorder()
	router.ServeHTTP(unauthorized, httptest.NewRequest(http.MethodGet, "/api/private", nil))
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d body=%s", unauthorized.Code, unauthorized.Body.String())
	}

	request := httptest.NewRequest(http.MethodGet, "/api/private", nil)
	request.Header.Set("Authorization", "Bearer deployment-secret")
	authorized := httptest.NewRecorder()
	router.ServeHTTP(authorized, request)
	if authorized.Code != http.StatusNoContent {
		t.Fatalf("status=%d body=%s", authorized.Code, authorized.Body.String())
	}
}

func TestValidateRemotePDFURLBlocksPrivateNetworks(t *testing.T) {
	for _, raw := range []string{
		"file:///tmp/paper.pdf",
		"http://127.0.0.1/paper.pdf",
		"http://10.0.0.1/paper.pdf",
		"http://user:pass@1.1.1.1/paper.pdf",
	} {
		if _, err := validateRemotePDFURL(t.Context(), raw); err == nil {
			t.Fatalf("expected %q to be rejected", raw)
		}
	}
	if _, err := validateRemotePDFURL(t.Context(), "https://1.1.1.1/paper.pdf"); err != nil {
		t.Fatalf("expected public HTTPS address to be accepted: %v", err)
	}
}

func TestSafeRemoteTransportRechecksAddressAtDialTime(t *testing.T) {
	transport := safeRemoteTransport()
	if transport.DialContext == nil {
		t.Fatal("safe transport must provide a guarded dialer")
	}
	if _, err := transport.DialContext(t.Context(), "tcp", "127.0.0.1:80"); err == nil {
		t.Fatal("expected dial-time loopback address to be rejected")
	}
}

func TestCollectPaperSearchFields_PrefersStructuredFields(t *testing.T) {
	intentCtx := models.IntentContext{
		Entities: map[string]any{
			"paper_title": "Attention Is All You Need",
		},
	}

	fields := collectPaperSearchFields(intentCtx, "帮我找 arXiv:1706.03762 这篇论文的实现仓库")
	if got := fields["paper_arxiv_id"]; got != "1706.03762" {
		t.Fatalf("expected arxiv id 1706.03762, got %v", got)
	}
	if got := fields["paper_search_query"]; got != "1706.03762" {
		t.Fatalf("expected search query to prefer arxiv id, got %v", got)
	}
	if got := fields["paper_title"]; got != "Attention Is All You Need" {
		t.Fatalf("expected paper title to be preserved, got %v", got)
	}
}

func TestCollectPaperSearchFields_ExtractsQuotedTitle(t *testing.T) {
	fields := collectPaperSearchFields(models.IntentContext{}, `请帮我检索《Attention Is All You Need》对应的公开仓库`)
	if got := fields["paper_title"]; got != "Attention Is All You Need" {
		t.Fatalf("expected quoted paper title, got %v", got)
	}
	if got := fields["paper_search_query"]; got != "Attention Is All You Need" {
		t.Fatalf("expected search query to use extracted title, got %v", got)
	}
}

func TestDirectBenchmarkTasksReuseDAGRuntime(t *testing.T) {
	if shouldAllocateDirectSandbox(&models.Task{AssignedTo: "research_coding_agent", Type: "dataset_profile"}) {
		t.Fatal("dataset profile should not allocate an unrelated direct sandbox")
	}
	if !shouldAllocateDirectSandbox(&models.Task{AssignedTo: "sandbox_agent", Type: "execute_code"}) {
		t.Fatal("ordinary sandbox task should keep direct sandbox allocation")
	}
}
