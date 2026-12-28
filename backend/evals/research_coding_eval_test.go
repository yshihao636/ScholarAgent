package evals_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"scholar-agent-backend/internal/evalrunner"
)

func TestResearchCodingBoundaries(t *testing.T) {
	offline(t)
	cases, err := evalrunner.CodingTasks()
	if err != nil || len(cases) != 16 {
		t.Fatalf("cases=%d err=%v", len(cases), err)
	}
	counts := map[string]int{}
	seen := map[string]bool{}
	for _, c := range cases {
		if c.ID == "" || seen[c.ID] {
			t.Fatal(c.ID)
		}
		seen[c.ID] = true
		counts[c.Expected]++
		if err := c.Check(t.Context(), "local-python"); err != nil {
			t.Errorf("%s: %v", c.ID, err)
		}
	}
	for k, want := range map[string]int{"repair": 5, "rollback": 2, "missing_asset": 1, "adapt": 5, "forgery": 1, "missing_column": 1, "no_entry": 1} {
		if counts[k] != want {
			t.Errorf("%s: %d", k, counts[k])
		}
	}
}

// Both external boundaries are scripted. The real Go harness still performs
// patching, rollback, digest checks, target recovery, validation and scoring.
func TestResearchCodingMockBoundary(t *testing.T) {
	offline(t)
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Fatal(err)
	}
	shim, err := os.ReadFile("testdata/mock_docker.py")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "docker"), append([]byte("#!"+python+" -I\n"), shim...), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	t.Setenv("OPENAI_API_KEY", "test-key-must-stay-on-host")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Messages []struct{ Content string } }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req.Messages) != 2 {
			t.Error("missing prompts")
			http.Error(w, "missing prompts", 400)
			return
		}
		prompt := req.Messages[1].Content
		proposal := map[string]any{"status": "unsupported", "diagnosis": "missing weights", "reason": "missing inference API"}
		switch {
		case strings.Contains(prompt, "private-checkpoint.json"), strings.Contains(prompt, "Inference code not released"):
		case strings.Contains(prompt, "Plan bounded paper-code repair"):
			path := "run.py"
			content := "# repaired\n"
			if strings.Contains(prompt, "FILE: stages/") {
				path = "stages/" + strings.Split(strings.Split(prompt, "FILE: stages/")[1], "\n")[0]
				content += "total = 1"
			} else {
				for key, score := range map[string]string{"arithmetic mean": "8", "CSV weights": "8.5", "median latency": "9", "dev accuracy": "0.875", "dot product": "28"} {
					if strings.Contains(prompt, key) {
						content += "score=" + score
					}
				}
			}
			proposal = map[string]any{"status": "patched", "diagnosis": "fixture exception", "patches": []any{map[string]string{"path": path, "content": content, "reason": "test patch"}}}
		case strings.Contains(prompt, "adapter strategies"):
			proposal = map[string]any{"status": "ready", "candidates": []any{map[string]string{"kind": "import_wrapper", "entrypoint": "model.py"}}}
		case strings.Contains(prompt, "Generate one Python"):
			proposal = map[string]any{"status": "ready", "adapter_code": "# --dataset --output-dir --limit --repo-root metrics.json predictions.jsonl run_manifest.json dataset_sha256"}
		default:
			t.Errorf("unexpected mock prompt %.100s", prompt)
		}
		payload, _ := json.Marshal(proposal)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"role":"assistant","content":%s},"finish_reason":"stop"}]}`, mustJSON(t, string(payload)))
	}))
	defer srv.Close()
	if err := evalrunner.Run(t.Context(), []string{"-suite", "research_coding", "-model", "mock", "-base-url", srv.URL, "-out-dir", dir}); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "report.json"))
	var report evalrunner.Report
	if err != nil || json.Unmarshal(b, &report) != nil || len(report.Rows) != 16 || strings.Contains(string(b), "test-key-must-stay-on-host") {
		t.Fatal("bad mock report")
	}
	for _, row := range report.Rows {
		switch row.Expected {
		case "repair", "adapt":
			if !row.Completed || row.Error != "" {
				t.Errorf("%s: %s", row.ID, row.Error)
			}
		case "rollback":
			if !row.RolledBack || len(row.Runs) != 3 || len(row.Calls) != 2 {
				t.Errorf("%s: rollback missing %s", row.ID, row.Error)
			}
		case "forgery":
			if row.Completed || !strings.Contains(row.Error, "target does not match original") {
				t.Errorf("expected a target mismatch, got %s", row.Error)
			}
		default:
			if !row.Refused {
				t.Errorf("%s: refused incorrectly: %s", row.ID, row.Error)
			}
		}
	}
}

func mustJSON(t *testing.T, s string) string {
	t.Helper()
	b, err := json.Marshal(s)
	if err != nil {
		t.Error(err)
	}
	return string(b)
}
