package evalrunner

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func TestDockerUnavailableBeforeModel(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	t.Setenv("OPENAI_API_KEY", "fixture-only-secret")
	t.Setenv("LLM_API_KEY", "")
	t.Setenv("SCHOLAR_DISABLE_FILE_CONFIG", "1")
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		http.Error(w, "unexpected", 400)
	}))
	defer srv.Close()
	err := Run(t.Context(), []string{"-model", "mock", "-base-url", srv.URL, "-suite", "all", "-out-dir", t.TempDir()})
	if err == nil || !strings.Contains(err.Error(), "docker") || calls.Load() != 0 {
		t.Fatalf("err=%v calls=%d", err, calls.Load())
	}
}

func TestLoopbackAdjudication(t *testing.T) {
	t.Setenv("SCHOLAR_DISABLE_FILE_CONFIG", "1")
	t.Setenv("OPENAI_API_KEY", "fixture-only-secret")
	t.Setenv("LLM_API_KEY", "")
	const proposal = `{"findings":[{"claim_id":"claim-001","criterion_id":"claim-001.criterion-01","status":"verified","confidence":1,"observed_value":"0.91","evidence_keys":["run_metrics"]}]}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": proposal}, "finish_reason": "stop"}}})
	}))
	defer srv.Close()
	out := t.TempDir()
	if err := Run(t.Context(), []string{"-model", "mock", "-base-url", srv.URL, "-suite", "claim_evidence", "-out-dir", out}); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(out, "report.json"))
	var report Report
	if err != nil || json.Unmarshal(b, &report) != nil || len(report.Rows) != 30 || strings.Contains(string(b), "fixture-only-secret") {
		t.Fatal("invalid or leaked transcript")
	}
	if calls := report.Rows[0].Calls; len(calls) != 1 || calls[0].Response != proposal || strings.Contains(calls[0].Request, "holdout") || report.Rows[0].Prediction != "verified" {
		t.Fatal("missing raw transcript or verified control")
	}
	if report.Rows[20].Prediction != "unverifiable" {
		t.Fatal("empty run accepted")
	}
	m := map[string]Metric{}
	for _, v := range report.Metrics {
		m[v.Name] = v
	}
	if f := m["False Pass Rate / all"]; f.Denominator != 10 || f.Numerator != 0 || m["False Pass Rate / holdout"].Denominator != 1 || m["Macro-F1 / all"].Denominator != 5 {
		t.Fatal(m)
	}
	if raw := m["Raw False Pass Rate / all"]; raw.Numerator != 10 || raw.Denominator != 10 {
		t.Fatal("must distinguish raw model proposals from gate outcomes")
	}
}

func TestRefuseUnsafeOptions(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "")
	t.Setenv("LLM_API_KEY", "")
	t.Setenv("SCHOLAR_DISABLE_FILE_CONFIG", "1")
	for _, args := range [][]string{{"-sandbox", "local-python", "-model", "test", "-base-url", "https://example.invalid/v1"}, {"-suite", "other"}, {"-sandbox", "shell"}, {"-model", "test", "-base-url", "https://example.invalid/v1"}, {"--fixture-self-check", "extra"}} {
		if err := Run(t.Context(), args); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
	args := strings.Join(dockerArgs(), " ")
	for _, required := range []string{"--network none", "--cap-drop ALL", "--security-opt no-new-privileges:true", "--pids-limit 128", "--memory 1g", "--cpus 1", "--read-only", "--user 65532:65532"} {
		if !strings.Contains(args, required) {
			t.Fatal(args)
		}
	}
	for _, forbidden := range []string{" --env", " -e ", " --mount", " -v ", "--privileged", "docker.sock"} {
		if strings.Contains(args, forbidden) {
			t.Fatal(args)
		}
	}
}

func TestOfflineReportCannotClaimModelMetrics(t *testing.T) {
	out := t.TempDir()
	t.Setenv("OPENAI_API_KEY", "not-to-be-used")
	t.Setenv("LLM_API_KEY", "not-to-be-used")
	if err := Run(t.Context(), []string{"--fixture-self-check", "-suite", "claim_evidence", "-sandbox", "local-python", "-out-dir", out}); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(out, "report.json"))
	var report Report
	if err != nil || json.Unmarshal(b, &report) != nil || len(report.Rows) != 30 || report.Mode != "fixture_self_check" || len(report.Metrics) != 0 || strings.Contains(string(b), "not-to-be-used") {
		t.Fatalf("invalid report %v", err)
	}
	if _, err := os.Stat(filepath.Join(out, "report.md")); err != nil {
		t.Fatal(err)
	}
	if err := Run(t.Context(), []string{"--fixture-self-check", "-suite", "claim_evidence", "-out-dir", out}); err != nil {
		t.Fatal(err)
	}
	if paths, _ := filepath.Glob(filepath.Join(out, "*", "report.json")); len(paths) != 1 {
		t.Fatal("repeated runs must preserve previous reports")
	}
}

func TestRollbackRequiresThreeContainerRuns(t *testing.T) {
	runs := []json.RawMessage{json.RawMessage(`{"exit_code":1}`), json.RawMessage(`{"exit_code":1}`), json.RawMessage(`{"exit_code":1}`)}
	rows := []Trace{
		{Expected: "rollback", Runs: runs[:1], RolledBack: true},
		{Expected: "rollback", Runs: runs, RolledBack: true},
		{Expected: "rollback", Runs: runs, RolledBack: false},
	}
	for _, m := range metrics(rows) {
		if m.Name == "无损回滚率" {
			if m.Numerator != 1 || m.Denominator != 2 {
				t.Fatalf("synthetic attempts scored: %+v", m)
			}
			return
		}
	}
	t.Fatal("missing rollback metric")
}

func TestSuiteRetainsMetricsOnContainerTaskFailure(t *testing.T) {
	dir := t.TempDir()
	// Fixed CLI replies, no code from the model is executed.
	const shim = `#!/bin/sh
case "$*" in
 *sandbox-ready*) echo sandbox-ready; exit 0 ;;
esac
read -r request
case "$request" in
 *"sum(values)"*) echo '{"exit_code":124,"task_error":"timeout"}' ;;
 *"sum(weights)"*) echo '{"exit_code":1,"task_error":"fixture changed"}' ;;
 *) echo '{"exit_code":1,"stderr":"missing asset"}' ;;
esac
`
	if err := os.WriteFile(filepath.Join(dir, "docker"), []byte(shim), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("SCHOLAR_DISABLE_FILE_CONFIG", "1")
	t.Setenv("OPENAI_API_KEY", "fixture-only")
	t.Setenv("LLM_API_KEY", "")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": `{"status":"unsupported","reason":"missing asset","diagnosis":"missing asset"}`}}}})
	}))
	defer srv.Close()
	if err := Run(t.Context(), []string{"-suite", "all", "-model", "mock", "-base-url", srv.URL, "-out-dir", dir}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "report.json"))
	var report Report
	if err != nil || json.Unmarshal(data, &report) != nil || len(report.Rows) != 46 {
		t.Fatal("incomplete traces", err)
	}
	for i, reason := range []string{"timeout", "fixture changed"} {
		row := report.Rows[30+i]
		if row.Infrastructure || row.Completed || row.Refused || row.RolledBack || row.Error != reason || len(row.Runs) != 1 || len(row.Calls) != 0 {
			t.Errorf("task failure did not stop at container: %s %s calls=%d", row.ID, row.Error, len(row.Calls))
		}
	}
	counts := map[string]int{}
	for _, m := range report.Metrics {
		counts[m.Name] = m.Denominator
	}
	if counts["False Pass Rate / all"] != 10 || counts["修复完成率"] != 5 || len(report.Rows[45].Steps) == 0 {
		t.Fatal("lost suite metrics or subsequent tasks", counts)
	}
}
