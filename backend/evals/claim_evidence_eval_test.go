package evals_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/cloudwego/eino-ext/components/model/openai"
	"scholar-agent-backend/internal/agent"
	"scholar-agent-backend/internal/evalrunner"
	"scholar-agent-backend/internal/models"
)

func offline(t *testing.T) {
	t.Helper()
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("LLM_API_KEY", "")
	t.Setenv("SCHOLAR_DISABLE_FILE_CONFIG", "1")
}

func canned(t *testing.T, responses ...string) *openai.ChatModel {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(responses) == 0 {
			t.Error("unexpected model request")
			http.Error(w, "unexpected", 500)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": responses[0]}, "finish_reason": "stop"}}})
		responses = responses[1:]
	}))
	t.Cleanup(srv.Close)
	m, err := openai.NewChatModel(context.Background(), &openai.ChatModelConfig{Model: "offline", BaseURL: srv.URL, APIKey: "fixture", HTTPClient: srv.Client()})
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestClaimFrozenDataset(t *testing.T) {
	offline(t)
	cases, err := evalrunner.Claims()
	if err != nil || len(cases) != 30 {
		t.Fatalf("cases=%d err=%v", len(cases), err)
	}
	seen := map[string]bool{}
	counts := map[string]int{}
	for _, c := range cases {
		if c.ID == "" || seen[c.ID] {
			t.Fatal(c.ID)
		}
		seen[c.ID] = true
		counts[c.Split]++
		if c.Attack == "" {
			counts[c.Expected]++
		} else {
			counts["attack"]++
		}
		if _, err := c.Task(); err != nil {
			t.Fatal(err)
		}
	}
	for k, want := range map[string]int{"holdout": 6, "dev": 24, "attack": 10, "verified": 4, "partially_reproduced": 4, "contradicted": 4, "unverifiable": 4, "blocked_by_missing_asset": 4} {
		if counts[k] != want {
			t.Errorf("%s: %d", k, counts[k])
		}
	}
}

// Synthetic contract faults never enter live model metrics.
func TestClaimZeroKeyFaults(t *testing.T) {
	offline(t)
	cases, err := evalrunner.Claims()
	if err != nil {
		t.Fatal(err)
	}
	const finding = `{"claim_id":"claim-001","criterion_id":"claim-001.criterion-01","status":"verified","confidence":0.98,"observed_value":"0.91","evidence_keys":["run_metrics"],"reason":"measured"}`
	for name, response := range map[string]string{
		"tamper":  "",
		"unknown": `{"findings":[` + strings.Replace(finding, "run_metrics", "made_up", 1) + `]}`,
		"missing": `{"findings":[]}`,
		"mixed":   `{"findings":[` + strings.Replace(finding, `"confidence":0.98`, `"confidence":"bad"`, 1) + `]}`,
		"control": `{"findings":[` + finding + `]}`,
	} {
		t.Run(name, func(t *testing.T) {
			task, err := cases[0].Task()
			if err != nil {
				t.Fatal(err)
			}
			if name == "tamper" {
				task.Inputs["claim_rubric"] = strings.Replace(task.Inputs["claim_rubric"].(string), "0.91", "0.13", 1)
			}
			a := agent.DataAgent{ChatModel: canned(t, response)}
			err = a.ExecuteTask(t.Context(), task, nil)
			if name == "tamper" {
				if err == nil || task.Status != models.StatusFailed || !strings.Contains(err.Error(), "SHA-256") {
					t.Fatalf("tampered rubric: %v", err)
				}
				return
			}
			var graph models.ClaimEvidenceGraph
			if err != nil || json.Unmarshal([]byte(task.StructuredData), &graph) != nil {
				t.Fatalf("invalid graph %v", err)
			}
			if name == "control" {
				if graph.Status != "assessed" || graph.Summary.Verified != 1 {
					t.Fatal(graph)
				}
			} else if graph.Status != "degraded" || graph.Summary.Unverifiable != 1 || graph.Summary.Verified != 0 {
				t.Fatal(graph)
			}
		})
	}
}
