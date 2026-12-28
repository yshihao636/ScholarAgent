package scheduler

import (
	"context"
	"testing"

	"scholar-agent-backend/internal/models"
	"scholar-agent-backend/internal/store"
)

type executorTestRunner struct{}

func (r *executorTestRunner) ExecuteTask(_ context.Context, _ *models.Task, _ map[string]interface{}) error {
	return nil
}

func TestBuildTaskInputs_MergesNodeInputsAndArtifacts(t *testing.T) {
	plan := &models.PlanGraph{
		Artifacts: map[string]models.Artifact{
			"parsed_paper": {
				Key:   "parsed_paper",
				Value: "论文标题：Attention Is All You Need",
			},
		},
	}
	task := &models.TaskNode{
		Inputs: map[string]any{
			"paper_title": "Attention Is All You Need",
		},
		RequiredArtifacts: []string{"parsed_paper"},
	}

	inputs, _ := buildTaskInputs(plan, task)
	if got := inputs["paper_title"]; got != "Attention Is All You Need" {
		t.Fatalf("expected node input paper_title to be preserved, got %v", got)
	}
	if got := inputs["parsed_paper"]; got != "论文标题：Attention Is All You Need" {
		t.Fatalf("expected artifact parsed_paper to be merged, got %v", got)
	}
}

func TestRoutedExecutorUsesResearchCodingRunner(t *testing.T) {
	defaultRunner := &executorTestRunner{}
	researchCodingRunner := &executorTestRunner{}
	executor := NewRoutedTaskExecutor(defaultRunner, defaultRunner, defaultRunner, researchCodingRunner)
	runner, err := executor.resolveRunner("research_coding_agent")
	if err != nil {
		t.Fatal(err)
	}
	if runner != researchCodingRunner {
		t.Fatal("research coding task was not routed to its dedicated runner")
	}
}

func TestClaimArtifactsUseJSONType(t *testing.T) {
	for _, key := range []string{"claim_rubric", "claim_evidence_graph"} {
		if got := inferArtifactType(key, &models.Task{}); got != "json" {
			t.Fatalf("inferArtifactType(%q)=%q, want json", key, got)
		}
	}
	if got := inferArtifactType("claim_verification_report", &models.Task{}); got != "report" {
		t.Fatalf("claim verification report type=%q, want report", got)
	}
}

func TestOnlyImagePlot(t *testing.T) {
	if value := inferArtifactValue("result_plot", &models.Task{Result: "no image"}); value != "" {
		t.Fatal("text masquerading as plot")
	}
	node := &models.TaskNode{Type: "paper_code_execute", ID: "task"}
	task := &models.Task{ImageBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}
	arts := buildArtifacts(node, task)
	if len(arts) != 1 || arts[0].Key != "result_plot" || arts[0].ProducerTaskID != node.ID || arts[0].Metadata["source_type"] != node.Type {
		t.Fatalf("missing direct plot %+v", arts)
	}
}

type captureRuntimeRunner struct{ task *models.Task }

func (r *captureRuntimeRunner) ExecuteTask(_ context.Context, t *models.Task, _ map[string]interface{}) error {
	r.task = t
	return nil
}
func TestClaimReceivesSourcesAndOptionalPlot(t *testing.T) {
	r := &captureRuntimeRunner{}
	plan := &models.PlanGraph{Artifacts: map[string]models.Artifact{
		"run_metrics": {Value: "accuracy=0.8", ProducerTaskID: "base", Metadata: map[string]any{"source_type": "paper_code_execute"}},
		"result_plot": {Value: "image", ProducerTaskID: "base", Metadata: map[string]any{"source_type": "paper_code_execute"}},
	}}
	node := &models.TaskNode{Type: "claim_evidence_build", AssignedTo: "data_agent", RequiredArtifacts: []string{"run_metrics"}}
	_, err := NewRoutedTaskExecutor(nil, r, nil).ExecuteTask(t.Context(), plan, node)
	if err != nil {
		t.Fatal(err)
	}
	sources, ok := r.task.Metadata["artifact_sources"].(map[string]models.ArtifactSource)
	if !ok || sources["result_plot"].ProducerTaskID != "base" || sources["run_metrics"].SourceType != "paper_code_execute" || r.task.Inputs["result_plot"] != "image" {
		t.Fatalf("missing source %+v", r.task)
	}
}

func TestTaskLocalInputCannotBorrowArtifactSource(t *testing.T) {
	r := &captureRuntimeRunner{}
	plan := &models.PlanGraph{Artifacts: map[string]models.Artifact{"run_metrics": {ProducerTaskID: "base", Value: "loss=0.8", Metadata: map[string]any{"source_type": "paper_code_execute"}}}}
	node := &models.TaskNode{Type: "claim_evidence_build", AssignedTo: "data_agent", Inputs: map[string]any{"run_metrics": "accuracy=0.99"}}
	if _, err := NewRoutedTaskExecutor(nil, r, nil).ExecuteTask(t.Context(), plan, node); err != nil {
		t.Fatal(err)
	}
	if r.task.Metadata["artifact_sources"].(map[string]models.ArtifactSource)["run_metrics"].ProducerTaskID != "" {
		t.Fatal("unrelated input inherited execution metadata")
	}
}

func TestDirectPlotSurvivesVisualization(t *testing.T) {
	plans := store.NewMemoryPlanStore()
	plan := governanceTestPlan("plot-plan", 1)
	plan.Nodes[0].Type = "result_visualization"
	plan.Artifacts["result_plot"] = models.Artifact{Value: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", ProducerTaskID: "run", Metadata: map[string]any{"source_type": "paper_code_execute"}}
	if err := plans.SavePlan(plan); err != nil {
		t.Fatal(err)
	}
	s := NewScheduler(plans, taskExecutorFunc(func(context.Context, *models.PlanGraph, *models.TaskNode) (*models.TaskExecutionResult, error) {
		return &models.TaskExecutionResult{Status: models.StatusCompleted, Artifacts: []models.Artifact{{Key: "result_plot", ProducerTaskID: "viz"}}}, nil
	}), &NoopEventPublisher{}, 1)
	if err := s.ExecutePlan(t.Context(), plan.ID); err != nil {
		t.Fatal(err)
	}
	final, err := plans.GetPlan(plan.ID)
	if err != nil || final.Status != models.StatusCompleted || final.Artifacts["result_plot"].ProducerTaskID != "run" {
		t.Fatal("visualization replaced direct plot", err)
	}
}

func TestMetricsNeverFallbackToSource(t *testing.T) {
	for _, key := range []string{"run_metrics", "rerun_metrics"} {
		task := &models.Task{Code: "accuracy = 0.8"}
		if got, _ := resolveArtifactPayload(key, task); got != "" {
			t.Errorf("%s contained source %q", key, got)
		}
		task.Result = "accuracy=0.7"
		if got, _ := resolveArtifactPayload(key, task); got != task.Result {
			t.Errorf("%s lost output", key)
		}
		task.Metadata = map[string]any{"artifact_values": map[string]string{key: ""}}
		if got, _ := resolveArtifactPayload(key, task); got != "" {
			t.Errorf("%s overrode explicit empty metrics", key)
		}
	}
}
