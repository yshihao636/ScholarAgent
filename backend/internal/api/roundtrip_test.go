package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"scholar-agent-backend/internal/events"
	"scholar-agent-backend/internal/models"
	"scholar-agent-backend/internal/planner"
	"scholar-agent-backend/internal/store"
)

func TestSurveyWithoutExecution(t *testing.T) {
	for _, input := range []string{
		"调研两种方法的差异，无需编写或运行代码",
		"只做调研，比较两种方法，不需要写代码或执行脚本",
		"梳理相关文献，不写也不跑代码",
		"请做文献综述，勿执行任何程序",
		"仅做调研，不要运行代码",
		"只做文献调研，不需要编程或做实验",
		"调研两种方法，无需写代码，也无需运行",
		"调研两种方法的差异，无需运行或编写代码",
		"只做调研，不用实际执行脚本或生成代码",
		"请调研两种方法，不涉及代码编写和运行",
		"调研两种方法的差异，不编写或运行代码，也不做 Benchmark",
	} {
		t.Run(input, func(t *testing.T) {
			intent := buildRuleIntentContext(input)
			if intent.IntentType != "General" || !planner.IsResearchOnly(input) {
				t.Fatalf("classification: %s", intent.IntentType)
			}
			plan, err := planner.NewPlanner().BuildPlan(t.Context(), intent)
			if err != nil || len(plan.Nodes) != 2 || plan.Nodes[0].Type != "general_research" || plan.Nodes[1].Type != "general_synthesis" {
				t.Fatalf("unexpected template %v %v", plan, err)
			}
		})
	}
	for _, input := range []string{"不写新代码，运行已有脚本", "先做调研，无需写或执行代码，但请运行现有脚本", "调研后无需执行代码，再运行 Python", "先调研，无需运行代码，但请编写代码", "调研不涉及代码编写，但要执行已有脚本"} {
		if DetectIntentType(input) != "Code_Execution" {
			t.Errorf("lost positive request: %s", input)
		}
	}
	intent := buildRuleIntentContext("调研后完整复现论文，无需编写或运行代码")
	plan := &models.PlanGraph{}
	configurePlanGovernance(plan, intent, "a", "s")
	if intent.IntentType != "Paper_Reproduction" || !plan.Approval.Required {
		t.Fatal("full reproduction lost its approval gate")
	}
}

func TestStreamResumesLatestAttempt(t *testing.T) {
	for _, end := range []string{"plan_completed", "plan_failed", "plan_canceled"} {
		t.Run(end, func(t *testing.T) {
			s := store.NewMemoryPlanStore()
			if err := s.SavePlan(&models.PlanGraph{ID: "r", OwnerID: "owner"}); err != nil {
				t.Fatal(err)
			}
			bus := events.NewBus()
			r := newPlanRuntime(nil, s, nil, bus)
			router := gin.New()
			r.register(router.Group("/api"))
			add := func(kind string) {
				if err := s.AppendEvent("r", models.PlanEvent{PlanID: "r", EventType: kind, Timestamp: time.Unix(10, 0)}); err != nil {
					t.Fatal(err)
				}
			}
			for _, k := range []string{"plan_started", "plan_failed", "task_retry_requested", "plan_started", "plan_failed", "task_retry_requested", "plan_started", "task_log", "task_log", end} {
				add(k)
			}
			request := func(user, cursor, path string) *httptest.ResponseRecorder {
				ctx, cancel := context.WithTimeout(t.Context(), time.Second)
				defer cancel()
				req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/plans/r/"+path, nil)
				req.Header.Set(userIDHeaderName, user)
				req.Header.Set("Last-Event-ID", cursor)
				resp := httptest.NewRecorder()
				router.ServeHTTP(resp, req)
				return resp
			}
			for _, path := range []string{"stream", "events"} {
				if request("foreign", "", path).Code != http.StatusForbidden {
					t.Fatal("foreign access")
				}
			}
			h := request("owner", "", "events").Body.String()
			if strings.Count(h, "task_retry_requested") != 2 {
				t.Fatal("history lost")
			}
			for cursor, want := range map[string]int{"": 2, "2": 2, "8": 1, "9": 0} {
				body := request("owner", cursor, "stream").Body.String()
				if strings.Count(body, "task_log") != want || strings.Count(body, "plan_failed")+strings.Count(body, "plan_completed")+strings.Count(body, "plan_canceled") != 1 || !strings.Contains(body, end) || !strings.Contains(body, "id: 10\n") {
					t.Errorf("cursor %q incorrect replay: %s", cursor, body)
				}
			}
		})
	}
}
