package demo

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
	"testing"
	"time"

	"scholar-agent-backend/internal/models"
)

func TestRecordedCatalog(t *testing.T) {
	var summary struct {
		Intent struct{ Samples, Classes int }
		Claim  evalSuite `json:"claim_evidence"`
		Coding evalSuite `json:"research_coding"`
	}
	if json.Unmarshal(Summary, &summary) != nil || summary.Intent.Samples != 80 || summary.Intent.Classes != 4 ||
		!summary.Claim.valid(30, 4) || !summary.Coding.valid(16, 3) {
		t.Fatal("wrong evaluation scope")
	}
	if len(Cases) != 3 || len(snapshots) != 3 {
		t.Fatal("expected three distinct cases")
	}
	for i, id := range []string{"attention", "debug", "benchmark"} {
		t.Run(id, func(t *testing.T) {
			if Cases[i].ID != id {
				t.Fatal("unexpected case order")
			}
			checkSnapshot(t, Cases[i])
		})
	}
}

// Raw JSON values from 9af3c348, including recorded ordering and numeric spelling.
func TestFrozenSnapshotsAndBootstrap(t *testing.T) {
	frozen := map[string][2]string{
		"attention": {"20f53e396bebcff5e7fa771968c7883eee7d871d3f787bef8eca732e6dd6a135", "26e760a9db04cab1cc213ea83b0cde71ea655537794d546a8e082f5fdaf13db1"},
		"debug":     {"82143d8e3290b325539f39b602e849fa6f50718e7cb84c2e3989a44cd56cc879", "bc5856146783a4e7a9c3d83bca68c2323c10f685bdf15b785429a9e8e1a50794"},
		"benchmark": {"c3567cfaaf84b8df94bf2a2b666f81cae63c8191bc6c2b3eecafed0b58741730", "a0899fb0ad44523e31f3bdae355a99c97e5efac4989a5119d68d6a1d0631176b"},
	}
	for id, hashes := range frozen {
		raw, _ := Snapshot(id)
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(raw, &fields); err != nil {
			t.Fatal(err)
		}
		for i, k := range []string{"plan", "events"} {
			if fmt.Sprintf("%x", sha256.Sum256(bytes.ReplaceAll(fields[k], []byte("\r\n"), []byte("\n")))) != hashes[i] {
				t.Errorf("%s: changed %s", id, k)
			}
		}
		if len(fields["review_notes"]) == 0 {
			t.Errorf("%s: missing review notes", id)
		}
	}
	catalog, err := json.Marshal(Cases)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"plan", "events", "review_notes"} {
		if bytes.Contains(catalog, []byte(`"`+key+`":`)) {
			t.Errorf("bootstrap includes %s", key)
		}
	}
}

type evalSuite struct {
	Status, Date, Dataset string
	SHA                   string `json:"code_sha"`
	Count                 int
	Models                []string
}

func (s evalSuite) valid(count, models int) bool {
	return s.Status == "verified" && s.Date == "2026-12-25" && s.Dataset == "synthetic" &&
		s.SHA == "12ffa1c4" && s.Count == count && len(s.Models) == models
}

var privateData = regexp.MustCompile(`(?i)/tmp/|/var/tmp/|/home/|/root/|/users/|/mnt/[a-z]/|[a-z]:\\\\|scholar_repo_workspace_|api[_-]?key|authorization|bearer\s|sk-[a-z0-9_-]{16,}|dashscope|cc-switch|localhost|127\.0\.0\.1|https?://[^/\s"]+@`)

func checkSnapshot(t *testing.T, item Case) {
	t.Helper()
	raw, ok := Snapshot(item.ID)
	if !ok || privateData.Match(raw) {
		t.Fatal("missing or unsanitized capture")
	}
	var detail struct {
		Case
		ReviewNotes map[string]string  `json:"review_notes"`
		URL         string             `json:"repo_url"`
		SHA         string             `json:"commit_sha"`
		CapturedAt  time.Time          `json:"captured_at"`
		Model       string             `json:"model"`
		Selected    string             `json:"default_selected_task_id"`
		Plan        models.PlanGraph   `json:"plan"`
		Events      []models.PlanEvent `json:"events"`
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&detail); err != nil {
		t.Fatal(err)
	}
	if detail.Case != item || item.CaptureStatus != "captured" || detail.CapturedAt.IsZero() || detail.Model != "qwen-plus" ||
		!regexp.MustCompile(`^https://github\.com/[\w.-]+/[\w.-]+$`).MatchString(detail.URL) ||
		!regexp.MustCompile(`^[a-f0-9]{40}$`).MatchString(detail.SHA) {
		t.Fatal("invalid capture metadata")
	}
	p, events := detail.Plan, detail.Events
	if p.OwnerID != "" || p.SessionID != "" || p.ID == "" || p.Status != models.StatusCompleted || len(p.Nodes) == 0 || p.Meta.CompletedNodes != len(p.Nodes) ||
		p.Meta.TotalNodes != len(p.Nodes) || len(events) < 2 || events[0].EventType != "plan_started" ||
		events[len(events)-1].EventType != "plan_completed" || p.Artifacts["repo_url"].Value != detail.URL {
		t.Fatal("incomplete plan or event history")
	}
	nodes := map[string]*models.TaskNode{}
	for _, n := range p.Nodes {
		if n == nil || n.ID == "" || nodes[n.ID] != nil || n.Status != p.Status {
			t.Fatal("invalid node")
		}
		nodes[n.ID] = n
	}
	expected := map[string]string{"attention": "claim_evidence_build", "debug": "paper_code_execute", "benchmark": "benchmark_validate"}
	if n := nodes[detail.Selected]; n == nil || n.Type != expected[item.ID] {
		t.Fatal("wrong initial selection")
	}
	last := map[string]models.PlanEvent{}
	for i, e := range events {
		if i < len(events)-1 && (e.EventType == "plan_completed" || e.EventType == "plan_failed" || e.EventType == "plan_canceled") {
			t.Fatalf("premature terminal event at %d", i)
		}
		if e.PlanID != p.ID || e.Timestamp.IsZero() || e.EventType == "" || (e.TaskID != "" && nodes[e.TaskID] == nil) {
			t.Fatalf("event %d is not part of the recorded plan", i)
		}
		if e.TaskStatus != "" {
			last[e.TaskID] = e
		}
	}
	for id, n := range nodes {
		e := last[id]
		if e.EventType != "task_completed" || e.TaskStatus != string(n.Status) || e.Payload["result"] != n.Result ||
			e.Payload["structured_data"] != n.StructuredData || e.Payload["code"] != n.Code {
			t.Errorf("replay differs at %s", n.Type)
		}
	}
	if item.ID != "benchmark" {
		var graph models.ClaimEvidenceGraph
		var rubric models.ClaimRubric
		if json.Unmarshal([]byte(p.Artifacts["claim_rubric"].Value), &rubric) != nil ||
			json.Unmarshal([]byte(p.Artifacts["claim_evidence_graph"].Value), &graph) != nil ||
			graph.Version != models.ClaimEvidenceGraphVersion || len(graph.Claims) == 0 ||
			len(rubric.SHA256) != 64 || graph.RubricSHA256 != rubric.SHA256 {
			t.Fatal("invalid evidence or frozen rubric")
		}
	}
	checkEvidence(t, item.ID, p)
}

func checkEvidence(t *testing.T, id string, p models.PlanGraph) {
	t.Helper()
	decode := func(key string, target any) {
		t.Helper()
		if err := json.Unmarshal([]byte(p.Artifacts[key].Value), target); err != nil {
			t.Fatalf("%s: %v", key, err)
		}
	}
	switch id {
	case "attention":
		var graph models.ClaimEvidenceGraph
		decode("claim_evidence_graph", &graph)
		if graph.Summary.Verified != 1 || graph.Summary.BlockedByMissingAsset != 1 {
			t.Fatal("expected structural evidence and missing WMT14 assets")
		}
		var plan models.AblationPlan
		decode("ablation_plan", &plan)
		if plan.Strategy != "bounded_tree_of_thoughts" || plan.Budget != (models.AblationBudget{MaxExperiments: 2, MaxGPUMinutes: 10, MaxWallMinutes: 30}) ||
			len(p.Nodes) != 11 || len(plan.Selected) == 0 || len(plan.Selected) > 2 || len(plan.PrunedIDs) == 0 {
			t.Fatal("missing bounded ablation selection")
		}
	case "debug":
		var patches []struct {
			Diff   string
			Before string `json:"before_sha256"`
			After  string `json:"after_sha256"`
		}
		decode("paper_patch_manifest", &patches)
		if len(patches) != 1 || !strings.HasPrefix(patches[0].Diff, "--- a/main.py\n+++ b/main.py\n@@") || len(patches[0].Before) != 64 ||
			len(patches[0].After) != 64 || patches[0].Before == patches[0].After {
			t.Fatal("missing patch evidence")
		}
		var report struct {
			Runs []struct {
				Exit   int    `json:"exit_code"`
				Stderr string `json:"stderr_preview"`
			}
		}
		decode("paper_debug_report", &report)
		if len(report.Runs) != 2 || report.Runs[0].Exit == 0 || !strings.Contains(report.Runs[0].Stderr, "KeyError: 'temps'") ||
			report.Runs[1].Exit != 0 {
			t.Fatal("expected real failure followed by successful rerun")
		}
	case "benchmark":
		var preflight, validation models.BenchmarkHarnessReport
		decode("benchmark_preflight_report", &preflight)
		decode("benchmark_validation_report", &validation)
		if len(p.Nodes) != 11 || preflight.SampleCount != 8 || preflight.Status != "passed" ||
			validation.Status != "validated" || validation.SampleCount != 30 || validation.DatasetSHA256 == "" ||
			validation.DatasetSHA256 != preflight.DatasetSHA256 {
			t.Fatal("invalid dataset or validation stages")
		}
		for _, key := range []string{"accuracy", "macro_f1"} {
			if math.Round(validation.Recomputed[key]*10000) != 8667 {
				t.Errorf("%s was not independently recomputed", key)
			}
		}
	}
}
