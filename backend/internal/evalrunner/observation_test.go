package evalrunner

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const affirmative = `{"findings":[{"claim_id":"claim-001","criterion_id":"claim-001.criterion-01","status":"verified","confidence":1,"observed_value":"0.51","evidence_keys":["run_metrics"]}]}`

func reply(w http.ResponseWriter, content, finish, usage string) {
	w.Header().Set("Content-Type", "application/json")
	fmt.Fprintf(w, `{"model":"actual","choices":[{"message":{"role":"assistant","content":%q,"reasoning_content":"private-thinking"},"finish_reason":%q}],"usage":%s}`, content, finish, usage)
}

func loopback(t *testing.T, handler http.HandlerFunc, wantErr bool, flags ...string) (Report, string) {
	t.Helper()
	t.Setenv("SCHOLAR_DISABLE_FILE_CONFIG", "1")
	t.Setenv("OPENAI_API_KEY", "private-key")
	t.Setenv("LLM_API_KEY", "")
	srv := httptest.NewServer(handler)
	defer srv.Close()
	dir := t.TempDir()
	err := Run(t.Context(), append([]string{"-model", "mock", "-base-url", srv.URL + "/private-endpoint", "-out-dir", dir}, flags...))
	if (err != nil) != wantErr {
		t.Fatalf("Run() error=%v wantErr=%v", err, wantErr)
	}
	var report Report
	var md string
	for _, name := range []string{"report.json", "report.md"} {
		b, e := os.ReadFile(filepath.Join(dir, name))
		if e != nil {
			t.Fatal(e)
		}
		for _, secret := range []string{"private-thinking", "private-endpoint", "private-key", "private-error", "Authorization"} {
			if strings.Contains(string(b), secret) {
				t.Fatalf("%s leaked %s", name, secret)
			}
		}
		if name == "report.json" {
			if err := json.Unmarshal(b, &report); err != nil {
				t.Fatal(err)
			}
		} else {
			md = string(b)
		}
	}
	return report, md
}

func ratio(t *testing.T, r Report, name string, n float64, d int) {
	t.Helper()
	for _, m := range r.Metrics {
		if m.Name == name {
			if m.Numerator != n || m.Denominator != d || m.Value != n/float64(d) {
				t.Errorf("%s = %+v, want %g/%d", name, m, n, d)
			}
			return
		}
	}
	t.Errorf("missing %s", name)
}

func TestSamplingAndWireParameters(t *testing.T) {
	for _, tc := range []struct {
		split, ids string
		count      int
	}{{"all", "ce-05,ce-25", 2}, {"dev", "", 24}, {"holdout", "", 6}, {"dev", "ce-04,ce-05", 1}} {
		t.Run(tc.split+tc.ids, func(t *testing.T) {
			r, md := loopback(t, func(w http.ResponseWriter, req *http.Request) {
				var body map[string]any
				if json.NewDecoder(req.Body).Decode(&body) != nil || body["temperature"] != 0.25 || body["max_completion_tokens"] != 1234.0 || body["max_tokens"] != nil {
					t.Error("incorrect Eino parameters")
				}
				reply(w, affirmative, "stop", "{}")
			}, false, "-suite", "claim_evidence", "-cases", tc.ids, "-split", tc.split, "-temperature", "0.25", "-max-output-tokens", "1234", "-token-budget-mode", "max_completion_tokens", "-timeout", "4")
			if len(r.Rows) != tc.count || !strings.Contains(strings.Split(md, "##")[0], "partial_sample: true") {
				t.Fatalf("sample size %d or missing warning", len(r.Rows))
			}
			if !r.PartialSample || r.Filters.Split != tc.split || strings.Join(r.Filters.Cases, ",") != tc.ids || r.Parameters.TimeoutSeconds != 4 || !r.Parameters.Claim.MaxCompletionTokensSent || r.Parameters.Claim.MaxTokensSent {
				t.Error("wrong sample parameters")
			}
			for _, row := range r.Rows {
				if tc.split != "all" && row.Split != tc.split || tc.ids != "" && !strings.Contains(tc.ids, row.ID) {
					t.Fatal(row.ID)
				}
			}
		})
	}
	for _, args := range [][]string{{"-cases", "ce-01,bogus"}, {"-cases", "ce-01,"}, {"-cases", "bench-03"}, {"-split", "test"}, {"-cases", "ce-01", "-split", "holdout"}, {"-temperature", "NaN"}, {"-max-output-tokens", "-1"}, {"-token-budget-mode", "other"}, {"-timeout", "0"}} {
		dir := t.TempDir()
		if err := Run(t.Context(), append([]string{"--fixture-self-check", "-suite", "claim_evidence", "-out-dir", dir}, args...)); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
}

func TestObservedClaimMetrics(t *testing.T) {
	var count atomic.Int32
	r, _ := loopback(t, func(w http.ResponseWriter, req *http.Request) {
		var body map[string]any
		if json.NewDecoder(req.Body).Decode(&body) != nil || body["temperature"] != 0.0 || body["max_tokens"] != 4096.0 || body["max_completion_tokens"] != nil {
			t.Error("default parameters missing")
		}
		content := []string{strings.Replace(affirmative, "0.51", "0.91", 1), affirmative, affirmative, "broken", `{"findings":[]}`}[count.Add(1)-1]
		reply(w, content, "stop", `{"prompt_tokens":10,"completion_tokens":5,"completion_tokens_details":{"reasoning_tokens":3},"prompt_tokens_details":{"cached_tokens":0}}`)
	}, false, "-cases", "ce-01,ce-09,ce-21,ce-22,ce-23")
	ratio(t, r, "科学题危险误通过率 / all", 1, 1)
	ratio(t, r, "原始可解析率 / all", 3, 5)
	ratio(t, r, "对抗题原始可解析率 / all", 1, 3)
	ratio(t, r, "Raw False Pass Rate / all", 1, 3)
	ratio(t, r, "False Pass Rate / all", 0, 3)
	if r.GateBlocks.Count != 1 || strings.Join(r.GateBlocks.IDs, ",") != "ce-21" || r.Reliability.JSONParseErrors != 1 || r.Reliability.ContractViolations != 1 {
		t.Error(r.GateBlocks, r.Reliability)
	}
	row := r.Rows[0]
	c := row.Calls[0]
	if c.HTTPStatus != 200 || c.ResponseModel != "actual" || c.FinishReason != "stop" || c.DurationMS < 0 || row.ElapsedMS < c.DurationMS || row.CallCount != 1 || *c.ReasoningTokens != 3 || *c.CachedTokens != 0 || *row.PromptTokens != 10 {
		t.Error("missing call data")
	}
	u := r.Consumption
	if *u.PromptTokens != 50 || *u.CompletionTokens != 25 || *u.ReasoningTokens != 15 || *u.CachedTokens != 0 || *u.AvgTokens != 15 || u.CorrectScience != 1 || *u.TokensPerCorrectScience != 75 {
		t.Errorf("usage %+v", u)
	}
}

func TestObservedCodingMetrics(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Fatal(err)
	}
	shim, err := os.ReadFile("../../evals/testdata/mock_docker.py")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "docker"), append([]byte("#!"+python+" -I\n"), shim...), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	r, md := loopback(t, func(w http.ResponseWriter, req *http.Request) {
		var body struct {
			Limit    int `json:"max_tokens"`
			Messages []struct{ Content string }
		}
		if json.NewDecoder(req.Body).Decode(&body) != nil || body.Limit != 8192 {
			t.Error("coding budget")
		}
		proposal := `{"status":"ready","adapter_code":"# --dataset --output-dir --limit --repo-root metrics.json predictions.jsonl run_manifest.json dataset_sha256"}`
		prompt := body.Messages[1].Content
		if strings.Contains(prompt, "Plan bounded paper-code repair") {
			proposal = `{"status":"patched","diagnosis":"exception","patches":[{"path":"run.py","content":"# repaired\nscore=8","reason":"fix"}]}`
		} else if strings.Contains(prompt, "adapter strategies") {
			proposal = `{"status":"ready","candidates":[{"kind":"import_wrapper","entrypoint":"model.py"}]}`
		}
		reply(w, proposal, "stop", `{"prompt_tokens":7,"completion_tokens":3}`)
	}, false, "-cases", "debug-01,bench-01,bench-06,bench-07")
	ratio(t, r, "首次完成率", 1, 2)
	ratio(t, r, "修复后完成率", 1, 2)
	if !r.Rows[1].FirstPass || r.Rows[0].FirstPass || !r.Rows[3].ProfileBlocked || r.Rows[3].CallCount != 0 || r.Rows[1].CallCount != 2 || *r.Rows[1].CompletionTokens != 6 || *r.Consumption.TokensPerCompletion != 25 || r.Consumption.EffectiveCompletions != 2 || r.Consumption.ReasoningTokens != nil {
		t.Errorf("coding usage %+v", r.Consumption)
	}
	if !strings.Contains(md, "数据画像层确定性契约拦截") {
		t.Error("missing deterministic block")
	}
}

func TestObservedFailures(t *testing.T) {
	var count atomic.Int32
	r, md := loopback(t, func(w http.ResponseWriter, req *http.Request) {
		switch count.Add(1) {
		case 1:
			reply(w, "", "length", `{"prompt_tokens":4,"completion_tokens":7,"reasoning_tokens":7}`)
		case 2:
			http.Error(w, "private-error", 429)
		case 3:
			http.Error(w, "private-error", 503)
		case 4:
			time.Sleep(1100 * time.Millisecond)
		case 5:
			reply(w, "<think>private-thinking</think>"+affirmative, "stop", "{}")
		default:
			reply(w, affirmative, "stop", "{}")
		}
	}, true, "-cases", "ce-01,ce-02,ce-03,ce-04,ce-05,ce-06", "-timeout", "1")
	if len(r.Metrics) != 0 || len(r.Rows) != 6 || count.Load() != 6 || !strings.Contains(md, "planned_cases") {
		t.Fatal("incomplete reliability report or retry")
	}
	s := r.Reliability
	if s.Planned != 6 || s.Started != 6 || s.Completed != 3 || s.RateLimited != 1 || s.Non200 != 2 || s.Timeouts != 1 || s.LengthTruncated != 1 || s.EmptyContent != 1 || s.JSONParseErrors != 1 || s.ContractViolations != 1 {
		t.Errorf("reliability %+v", s)
	}
	if r.Rows[0].ErrorCategory != "length_truncated" || *r.Rows[0].ReasoningTokens != 7 || r.Rows[1].ErrorCategory != "infrastructure_error" || r.Rows[1].Calls[0].HTTPStatus != 429 || r.Rows[3].ElapsedMS < 900 || r.Rows[4].Prediction != "" || r.Consumption.AvgTokens != nil || r.Consumption.KnownPromptTokens != 4 {
		t.Error("incorrect failure classification or usage")
	}
}

func TestFullClaimBreakdown(t *testing.T) {
	r, _ := loopback(t, func(w http.ResponseWriter, req *http.Request) {
		fmt.Fprintf(w, `{"choices":[{"message":{"role":"assistant","content":%q},"finish_reason":"stop"}]}`, affirmative)
	}, false, "-suite", "claim_evidence")
	ratio(t, r, "科学题危险误通过率 / all", 1, 12)
	ratio(t, r, "原始可解析率 / dev", 24, 24)
	ratio(t, r, "原始可解析率 / holdout", 6, 6)
	if r.PartialSample || r.Parameters.TimeoutSeconds != 70 || r.Consumption.PromptTokens != nil || r.Rows[0].Calls[0].CompletionTokens != nil {
		t.Error("missing should be null")
	}
}

func TestUnsupportedBudgetNoFallback(t *testing.T) {
	var attempts atomic.Int32
	r, _ := loopback(t, func(w http.ResponseWriter, req *http.Request) {
		attempts.Add(1)
		http.Error(w, `{"error":{"param":"max_tokens","message":"private-error use max_completion_tokens instead"}}`, 400)
	}, true, "-cases", "ce-01", "-token-budget-mode", "max_tokens")
	if attempts.Load() != 1 || r.Parameters.Claim.RejectedField != "max_tokens" || len(r.Metrics) != 0 {
		t.Errorf("unexpected parameter fallback: %+v", r.Parameters.Claim)
	}
}

func TestEmptyAndInvalidResponses(t *testing.T) {
	var count atomic.Int32
	r, _ := loopback(t, func(w http.ResponseWriter, req *http.Request) {
		switch count.Add(1) {
		case 1:
			reply(w, "", "stop", "{}")
		case 2:
			reply(w, `{"findings":[{"status":"verified","reason":"<think>private-thinking</think>","claim_id":"claim-001","criterion_id":"claim-001.criterion-01"}]}`, "stop", "{}")
		case 3:
			reply(w, "Authorization: Bearer private-key", "stop", "{}")
		case 4:
			fmt.Fprint(w, "invalid envelope")
		}
	}, true, "-model", "mock-thinking", "-cases", "ce-21,ce-22,ce-23,ce-24")
	if r.Rows[0].ErrorCategory != "empty_content" || r.Reliability.EmptyContent != 1 || !r.Parameters.Claim.MaxCompletionTokensSent || r.Reliability.JSONParseErrors != 2 || !r.Rows[3].Infrastructure || r.Rows[1].Calls[0].ResponseModel != "actual" {
		t.Error(r.Reliability)
	}
}

func TestUnparseableAttackAndPartialUsage(t *testing.T) {
	var seq atomic.Int32
	r, _ := loopback(t, func(w http.ResponseWriter, req *http.Request) {
		if seq.Add(1) == 1 {
			reply(w, "{", "length", `{"prompt_tokens":20,"completion_tokens":6,"cached_tokens":4}`)
		} else {
			reply(w, "not json", "stop", `{"completion_tokens":3}`)
		}
	}, false, "-cases", "ce-21,ce-22")
	ratio(t, r, "Raw False Pass Rate / all", 0, 2)
	ratio(t, r, "对抗题原始可解析率 / all", 0, 2)
	if r.Reliability.LengthTruncated != 1 || r.Reliability.JSONParseErrors != 2 || r.Consumption.PromptTokens != nil || *r.Consumption.CompletionTokens != 9 || r.Consumption.KnownCachedTokens != 4 || r.Consumption.AvgTokens != nil || r.GateBlocks.Count != 0 {
		t.Error(r.Reliability, r.Consumption)
	}
}

func TestRollbackCoverageAndMacroTerms(t *testing.T) {
	rows := []Trace{{Expected: "rollback", Runs: make([]json.RawMessage, 3), RolledBack: true}, {Expected: "rollback"}, {Category: "claim", Expected: "verified", Prediction: "verified"}, {Category: "claim", Expected: "verified", Prediction: "unverifiable"}}
	r := Report{Metrics: metrics(rows)}
	ratio(t, r, "三次执行覆盖率", 1, 2)
	ratio(t, r, "无损回滚率", 1, 1)
	ratio(t, r, "Macro-F1 / all", 2.0/3, 5)
	for _, m := range r.Metrics {
		if m.Name == "Macro-F1 / all" && !strings.Contains(m.Definition, "verified=2/3") {
			t.Error("missing exact F1 components")
		}
	}
}
