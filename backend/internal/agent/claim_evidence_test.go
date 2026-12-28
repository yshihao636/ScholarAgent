package agent

import (
	"encoding/json"
	"testing"

	"scholar-agent-backend/internal/models"
)

func TestClaimRubricExtractionFreezesStableContract(t *testing.T) {
	modelResponse := `{
		"paper_title":"Tiny Reproduction Study",
		"claims":[{
			"title":"Accuracy claim",
			"statement":"The method reaches 80 percent accuracy.",
			"source_locator":"Table 1",
			"claim_type":"quantitative",
			"importance":0.9,
			"criteria":[{
				"description":"Evaluate accuracy using the paper protocol.",
				"metric_name":"accuracy",
				"expected_value":0.8,
				"tolerance":0.01,
				"unit":"ratio",
				"required_evidence":["paper","run","metric"]
			}]
		}]
	}`
	task := &models.Task{
		Name:        "Freeze rubric",
		Type:        "claim_rubric_extract",
		Description: "Extract independently gradable paper claims.",
		Inputs:      map[string]any{"parsed_paper": "Tiny Reproduction Study, Table 1: accuracy 80%."},
	}
	agent := &LibrarianAgent{Name: "librarian_agent", ChatModel: newTestChatModel(t, modelResponse)}

	if err := agent.executeClaimRubricExtraction(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	if task.Status != models.StatusCompleted || task.StructuredData == "" {
		t.Fatalf("unexpected task result: status=%s structured=%t", task.Status, task.StructuredData != "")
	}

	var rubric models.ClaimRubric
	if err := json.Unmarshal([]byte(task.StructuredData), &rubric); err != nil {
		t.Fatal(err)
	}
	if rubric.Version != models.ClaimRubricVersion || rubric.SHA256 == "" {
		t.Fatalf("rubric contract was not frozen: %#v", rubric)
	}
	if rubric.Claims[0].ID != "claim-001" || rubric.Claims[0].Criteria[0].ID != "claim-001.criterion-01" {
		t.Fatalf("unstable claim IDs: %#v", rubric.Claims[0])
	}
	if got := claimRubricSHA256(rubric); got != rubric.SHA256 {
		t.Fatalf("rubric hash mismatch: got=%s want=%s", got, rubric.SHA256)
	}
	values, ok := task.Metadata["artifact_values"].(map[string]string)
	if !ok || values["claim_rubric"] == "" || values["claim_rubric_report"] == "" {
		t.Fatalf("claim artifacts were not routed: %#v", task.Metadata)
	}
}

func TestClaimEvidenceBuildRequiresDirectExecutionEvidence(t *testing.T) {
	rubric := testClaimRubric(t)
	rubricJSON, err := json.Marshal(rubric)
	if err != nil {
		t.Fatal(err)
	}
	proposal := `{"findings":[{
		"claim_id":"claim-001",
		"criterion_id":"claim-001.criterion-01",
		"status":"verified",
		"confidence":0.95,
		"observed_value":"repository documents the metric",
		"evidence_keys":["repo_manifest"],
		"reason":"The repository describes an accuracy target."
	}]}`
	task := &models.Task{
		Name: "Build evidence graph",
		Type: "claim_evidence_build",
		Inputs: map[string]any{
			"claim_rubric":  string(rubricJSON),
			"repo_manifest": `{"entrypoint":"train.py"}`,
		},
	}
	agent := &DataAgent{Name: "data_agent", ChatModel: newTestChatModel(t, proposal)}

	if err := agent.executeClaimEvidenceBuild(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	graph := decodeClaimEvidenceGraph(t, task.StructuredData)
	verdict := graph.Claims[0].Criteria[0]
	if verdict.Status != models.ClaimStatusUnverifiable || verdict.Confidence > 0.25 {
		t.Fatalf("non-execution evidence incorrectly verified a claim: %#v", verdict)
	}
	if graph.Claims[0].Title == "" || verdict.Description == "" {
		t.Fatalf("visualization labels are missing: %#v", graph.Claims[0])
	}
}

func TestClaimEvidenceBuildDegradesIncompleteAdjudication(t *testing.T) {
	rubric := testClaimRubric(t)
	rubric.Claims[0].Criteria = append(rubric.Claims[0].Criteria, models.ClaimCriterion{
		ID:               "claim-001.criterion-02",
		Description:      "Run a second independently gradable check.",
		RequiredEvidence: []string{"run"},
	})
	rubric.SHA256 = claimRubricSHA256(rubric)
	rubricJSON, err := json.Marshal(rubric)
	if err != nil {
		t.Fatal(err)
	}
	proposal := `{"findings":[{
		"claim_id":"claim-001",
		"criterion_id":"claim-001.criterion-01",
		"status":"verified",
		"confidence":0.9,
		"evidence_keys":["run_metrics"],
		"reason":"The measured accuracy matches."
	}]}`
	task := &models.Task{
		Type: "claim_evidence_build",
		Inputs: map[string]any{
			"claim_rubric": string(rubricJSON),
			"run_metrics":  `{"accuracy":0.8}`,
		},
	}
	agent := &DataAgent{Name: "data_agent", ChatModel: newTestChatModel(t, proposal)}

	if err := agent.executeClaimEvidenceBuild(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	graph := decodeClaimEvidenceGraph(t, task.StructuredData)
	if graph.Status != "degraded" || graph.Summary.Unverifiable != 1 {
		t.Fatalf("incomplete adjudication was not degraded: %#v", graph)
	}
	for _, verdict := range graph.Claims[0].Criteria {
		if verdict.Status != models.ClaimStatusUnverifiable {
			t.Fatalf("degraded graph retained an unsupported verdict: %#v", verdict)
		}
	}
}

func TestClaimEvidenceRejectsRehashedNonCanonicalRubric(t *testing.T) {
	rubric := testClaimRubric(t)
	rubric.Claims[0].Criteria[0].ID = "criterion-forged"
	rubric.SHA256 = claimRubricSHA256(rubric)
	raw, err := json.Marshal(rubric)
	if err != nil {
		t.Fatal(err)
	}

	_, _, err = claimRubricFromTask(&models.Task{Inputs: map[string]any{"claim_rubric": string(raw)}})
	if err == nil {
		t.Fatal("expected a rehashed non-canonical rubric to be rejected")
	}
}

func testClaimRubric(t *testing.T) models.ClaimRubric {
	t.Helper()
	rubric, err := normalizeClaimRubric(models.ClaimRubric{
		PaperTitle: "Tiny Reproduction Study",
		Claims: []models.PaperClaim{{
			Title:         "Accuracy claim",
			Statement:     "The method reaches 80 percent accuracy.",
			SourceLocator: "Table 1",
			ClaimType:     "quantitative",
			Importance:    0.9,
			Criteria: []models.ClaimCriterion{{
				Description:      "Evaluate accuracy using the paper protocol.",
				MetricName:       "accuracy",
				RequiredEvidence: []string{"paper", "run", "metric"},
			}},
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	return rubric
}

func decodeClaimEvidenceGraph(t *testing.T, raw string) models.ClaimEvidenceGraph {
	t.Helper()
	var graph models.ClaimEvidenceGraph
	if err := json.Unmarshal([]byte(raw), &graph); err != nil {
		t.Fatal(err)
	}
	return graph
}

func TestClaimAdjudicationContract(t *testing.T) {
	rubric, _ := json.Marshal(testClaimRubric(t))
	for _, tc := range []struct{ name, keys, metric, observed, extra, want string }{
		{"comparison", "comparison_report", "", "0.8", "", "assessed"},
		{"empty", "run_metrics", "paper entry completed without textual output", "0.8", "", "assessed"},
		{"wrong metric", "run_metrics", "loss=0.8", "0.8", "", "assessed"},
		{"invented", "run_metrics", "accuracy=0.3", "0.8", "", "assessed"},
		{"unknown", "nonexistent", "", "0.8", "", "degraded"},
		{"malformed", "run_metrics", "accuracy=0.8", "0.8", `,{"status":false}`, "degraded"},
		{"duplicate", "run_metrics", "accuracy=0.8", "0.8", `,{"criterion_id":"claim-001.criterion-01","claim_id":"claim-001","status":"verified"}`, "degraded"},
	} {
		for _, status := range []string{"verified", "partially_reproduced", "contradicted"} {
			t.Run(tc.name+status, func(t *testing.T) {
				response := `{"findings":[{"claim_id":" claim-001 ","criterion_id":" claim-001.criterion-01 ","confidence":1,"status":"` + status + `","observed_value":"` + tc.observed + `","evidence_keys":["` + tc.keys + `"]}` + tc.extra + `]}`
				task := &models.Task{Metadata: runSources(), Inputs: map[string]any{"claim_rubric": string(rubric), "comparison_report": "accuracy=0.8", "run_metrics": tc.metric}}
				a := &DataAgent{ChatModel: newTestChatModel(t, response)}
				if err := a.executeClaimEvidenceBuild(t.Context(), task); err != nil {
					t.Fatal(err)
				}
				graph := decodeClaimEvidenceGraph(t, task.StructuredData)
				v := graph.Claims[0].Criteria[0]
				if graph.Status != tc.want || v.Status != "unverifiable" || v.Confidence > 0.25 {
					t.Fatalf("status=%s verdict=%+v", graph.Status, v)
				}
			})
		}
	}
}

func TestDiscardPartiallyDecodedClaimProposal(t *testing.T) {
	rubric, _ := json.Marshal(testClaimRubric(t))
	task := &models.Task{Metadata: runSources(), Inputs: map[string]any{"claim_rubric": string(rubric), "run_metrics": "accuracy=0.8"}}
	response := `{"findings":[{"claim_id":"claim-001","criterion_id":"claim-001.criterion-01","confidence":1,"status":"verified","observed_value":"0.8","reason":false,"evidence_keys":["run_metrics"]}]}`
	a := &DataAgent{ChatModel: newTestChatModel(t, response)}
	if err := a.executeClaimEvidenceBuild(t.Context(), task); err != nil {
		t.Fatal(err)
	}
	g := decodeClaimEvidenceGraph(t, task.StructuredData)
	if g.Status != "degraded" || g.Summary.Unverifiable != 1 || len(g.Claims[0].Criteria[0].EvidenceIDs) != 0 {
		t.Fatalf("partial verdict retained %+v", g)
	}
}

func runSources() map[string]any {
	return map[string]any{"artifact_sources": map[string]models.ArtifactSource{"run_metrics": {ProducerTaskID: "baseline", SourceType: "paper_code_execute"}}}
}

func TestDirectMetricObservationAndUnavailableKeys(t *testing.T) {
	for _, metric := range []string{"accuracy=0.8", `{"accuracy":0.8}`, `{"train":{"accuracy":0.8}}`} {
		rubric, _ := json.Marshal(testClaimRubric(t))
		task := &models.Task{Metadata: runSources(), Inputs: map[string]any{"claim_rubric": string(rubric), "run_metrics": metric}}
		response := `{"findings":[{"claim_id":" claim-001 ","criterion_id":" claim-001.criterion-01 ","confidence":1,"status":"verified","observed_value":"accuracy=0.8","evidence_keys":["run_metrics","rerun_metrics"]}]}`
		a := &DataAgent{ChatModel: newTestChatModel(t, response)}
		if err := a.executeClaimEvidenceBuild(t.Context(), task); err != nil {
			t.Fatal(err)
		}
		g := decodeClaimEvidenceGraph(t, task.StructuredData)
		v := g.Claims[0].Criteria[0]
		if g.Status != "assessed" || v.Status != "verified" || len(v.EvidenceIDs) != 1 || v.EvidenceIDs[0] != "evidence-run-metrics" || v.CriterionID != "claim-001.criterion-01" {
			t.Fatalf("wrong verdict %+v", v)
		}
	}
}

func TestPlotOnlyProvesArtifactExistence(t *testing.T) {
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	for _, tc := range []struct {
		source, value, observed, kind string
		available                     bool
	}{
		{"paper_code_execute", png, "present", "qualitative", true},
		{"paper_code_execute", png, "0.8", "quantitative", true},
		{"paper_code_execute", png, "better curve", "qualitative", true},
		{"result_visualization", png, "present", "qualitative", false},
		{"paper_code_execute", "YWJj", "present", "qualitative", false},
		{"", png, "present", "qualitative", false},
	} {
		r := testClaimRubric(t)
		r.Claims[0].ClaimType = tc.kind
		r.Claims[0].Criteria[0].RequiredEvidence = []string{"figure"}
		if tc.kind == "qualitative" {
			r.Claims[0].Criteria[0].MetricName = ""
		}
		task := &models.Task{Inputs: map[string]any{"result_plot": tc.value}, Metadata: map[string]any{"artifact_sources": map[string]models.ArtifactSource{"result_plot": {ProducerTaskID: "producer", SourceType: tc.source}}}}
		nodes, values, _ := collectClaimEvidence(task)
		findings := claimEvidenceProposal{Findings: []claimCriterionFinding{{ClaimID: "claim-001", CriterionID: "claim-001.criterion-01", Status: "verified", Confidence: 1, EvidenceKeys: []string{"result_plot"}, ObservedValue: tc.observed}}}
		results, err := buildClaimEvidenceResults(r, findings, nodes, values, true, "")
		if err != nil || (values["result_plot"] != "") != tc.available || results[0].Status != "unverifiable" || results[0].Confidence > 0.25 {

			t.Fatalf("%+v: %+v %v", tc, results, err)
		}
	}
}

func TestObservationListRequiresEachNamedValue(t *testing.T) {
	loc := claimCriterionLocation{claimType: "quantitative", criterion: models.ClaimCriterion{MetricName: "accuracy"}}
	for observed, want := range map[string]bool{"accuracy=0.80, sample_count=100, seed=7": true, "accuracy=0.80, seed=9": false, "sample_count=100": false, "accuracy=0.9, accuracy=0.8": false} {
		if got := supportsObservation(loc, "run_metrics", `{"accuracy":0.8,"sample_count":100,"seed":7}`, observed); got != want {
			t.Errorf("%q supported=%v", observed, got)
		}
	}
}

func TestObservationBoundToOneAblationRecord(t *testing.T) {
	const data = `{"results":[{"latency_median_ms":10,"output_l2":9},{"latency_median_ms":12,"output_l2":5}],"comparisons_percent_vs_baseline":{"v1":{"latency_median_ms":20,"output_l2":-44.4}}}`
	for _, tc := range []struct {
		unit, observed string
		want           bool
	}{
		{"ms", "20", false}, {"ms", "latency_median_ms=10, output_l2=5", false},
		{"ms", "latency_median_ms=12, output_l2=5", true},
		{"percent_change", "20", true}, {"percent_change", "10", false},
	} {
		loc := claimCriterionLocation{claimType: "quantitative", criterion: models.ClaimCriterion{MetricName: "latency_median_ms", Unit: tc.unit}}
		if got := supportsObservation(loc, "run_metrics", data, tc.observed); got != tc.want {
			t.Errorf("%s %s supported=%t", tc.unit, tc.observed, got)
		}
	}
}
