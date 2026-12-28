package planner

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"scholar-agent-backend/internal/models"

	"github.com/cloudwego/eino/components/model"
	"github.com/cloudwego/eino/schema"
)

func TestBuildPaperReproductionInputsExplicitSmokeOverridesNegatedBLEU(t *testing.T) {
	inputs := buildPaperReproductionInputs(models.IntentContext{
		RawIntent:   "明确采用 smoke，不训练 WMT14，不做论文 BLEU 复现",
		Entities:    map[string]any{"smoke_reproduction": true},
		Constraints: map[string]any{"reproduction_mode": "smoke"},
	})
	if got := inputs["requested_reproduction_mode"]; got != "smoke" {
		t.Fatalf("requested_reproduction_mode=%v", got)
	}
	if got := inputs["full_reproduction_requested"]; got != false {
		t.Fatalf("full_reproduction_requested=%v", got)
	}
}

func TestBuildRepoDiscoveryInputsIncludesPreferredRepository(t *testing.T) {
	inputs := buildRepoDiscoveryInputs(models.IntentContext{
		Entities: map[string]any{
			"paper_title":        "Attention Is All You Need",
			"preferred_repo_url": "https://github.com/harvardnlp/annotated-transformer",
		},
	})
	if got := inputs["preferred_repo_url"]; got != "https://github.com/harvardnlp/annotated-transformer" {
		t.Fatalf("preferred_repo_url=%v", got)
	}
}

func TestPaperReproductionAddsBoundedAblationDesignWhenRequested(t *testing.T) {
	intent := models.IntentContext{
		RawIntent:  "复现 Transformer 并做最多 2 组轻量消融，总耗时 30 分钟，GPU 时间不超过 10 分钟",
		IntentType: "Paper_Reproduction",
		Entities:   map[string]any{"needs_ablation": true, "paper_title": "Transformer"},
		Constraints: map[string]any{
			"reproduction_mode": "smoke",
		},
	}
	plan, err := NewPlanner().BuildPlan(t.Context(), intent)
	if err != nil {
		t.Fatal(err)
	}
	var design, prepare *models.TaskNode
	for _, node := range plan.Nodes {
		switch node.Type {
		case "ablation_design":
			design = node
		case "repo_prepare":
			prepare = node
		}
	}
	if design == nil || prepare == nil {
		t.Fatalf("missing ablation design or repo prepare node")
	}
	if got := design.Inputs["ablation_max_experiments"]; got != 2 {
		t.Fatalf("max experiments=%v", got)
	}
	if got := design.Inputs["ablation_max_wall_minutes"]; got != 30 {
		t.Fatalf("max wall minutes=%v", got)
	}
	if got := design.Inputs["ablation_max_gpu_minutes"]; got != 10 {
		t.Fatalf("max GPU minutes=%v", got)
	}
	if !containsArtifact(prepare.RequiredArtifacts, "ablation_plan") {
		t.Fatalf("repo_prepare does not consume ablation_plan: %#v", prepare.RequiredArtifacts)
	}
}

func TestCustomDatasetBenchmarkBuildsBoundedAdapterHarness(t *testing.T) {
	uploaded := []map[string]any{{
		"id": "upload-1", "name": "reviews.csv", "storage_path": "/tmp/reviews.csv", "text_excerpt": "review,label",
	}}
	intent := models.IntentContext{
		RawIntent:  "用 https://github.com/example/research-repo 跑 benchmark，输入列是 review，标签列是 label，最多 64 条样本",
		IntentType: "Custom_Benchmark",
		Entities: map[string]any{
			"needs_custom_benchmark": true,
			"preferred_repo_url":     "https://github.com/example/research-repo",
			"uploaded_files":         uploaded,
		},
	}
	plan, err := NewPlanner().BuildPlan(t.Context(), intent)
	if err != nil {
		t.Fatal(err)
	}
	if plan.IntentType != "Custom_Benchmark" || len(plan.Nodes) != 11 {
		t.Fatalf("unexpected custom benchmark graph: intent=%s nodes=%d", plan.IntentType, len(plan.Nodes))
	}
	wantedTypes := []string{
		"dataset_profile", "repo_discovery", "repo_prepare", "benchmark_adapter_generate", "resolve_dependencies",
		"prepare_runtime", "install_dependencies", "benchmark_adapter_preflight", "benchmark_execute", "benchmark_validate", "framework_report",
	}
	for index, taskType := range wantedTypes {
		if plan.Nodes[index].Type != taskType {
			t.Fatalf("node %d type=%s, want %s", index, plan.Nodes[index].Type, taskType)
		}
	}
	profile := plan.Nodes[0]
	if profile.AssignedTo != "research_coding_agent" || profile.Inputs["benchmark_input_column"] != "review" || profile.Inputs["benchmark_target_column"] != "label" {
		t.Fatalf("unexpected dataset profile node: %#v", profile)
	}
	discovery := plan.Nodes[1]
	if len(discovery.RequiredArtifacts) != 0 || discovery.Inputs["preferred_repo_url"] != "https://github.com/example/research-repo" {
		t.Fatalf("custom repository discovery incorrectly depends on a paper: %#v", discovery)
	}
	prepare := plan.Nodes[2]
	preparedUploads := prepare.Inputs["uploaded_files"].([]map[string]any)
	if _, leaked := preparedUploads[0]["text_excerpt"]; leaked {
		t.Fatalf("workspace upload reference retained text excerpt: %#v", preparedUploads)
	}
	execute := plan.Nodes[8]
	if execute.Inputs["benchmark_max_samples"] != 64 {
		t.Fatalf("benchmark sample budget=%v", execute.Inputs["benchmark_max_samples"])
	}
	if !containsArtifact(plan.Nodes[9].RequiredArtifacts, "benchmark_execution_report") || !containsArtifact(execute.RequiredArtifacts, "validated_benchmark_adapter_spec") || !containsArtifact(plan.Nodes[9].OutputArtifacts, "benchmark_validation_report") {
		t.Fatalf("benchmark evidence contracts are incomplete")
	}
}

func TestPaperReproductionRoutesRepositoryDebugToResearchCodingAgent(t *testing.T) {
	t.Setenv("OPENAI_API_KEY", "")
	intent := models.IntentContext{
		RawIntent:  "复现 Transformer，遇到论文代码错误时调试，并画出重跑结果",
		IntentType: "Paper_Reproduction",
		Entities: map[string]any{
			"paper_title": "Transformer",
			"needs_fix":   true,
			"needs_plot":  true,
		},
		Constraints: map[string]any{"reproduction_mode": "smoke"},
	}
	plan, err := NewPlanner().BuildPlan(t.Context(), intent)
	if err != nil {
		t.Fatal(err)
	}
	var rubric, baseline, gapDebug, compare, visualize, evidence *models.TaskNode
	for _, node := range plan.Nodes {
		switch node.Type {
		case "claim_rubric_extract":
			rubric = node
		case "paper_code_execute":
			baseline = node
		case "fix_and_rerun":
			gapDebug = node
		case "paper_compare":
			compare = node
		case "result_visualization":
			visualize = node
		case "claim_evidence_build":
			evidence = node
		}
	}
	if rubric == nil || baseline == nil || gapDebug == nil || compare == nil || visualize == nil || evidence == nil {
		t.Fatalf("missing claim-aware repository debug flow: rubric=%v baseline=%v gap=%v compare=%v visualize=%v evidence=%v", rubric != nil, baseline != nil, gapDebug != nil, compare != nil, visualize != nil, evidence != nil)
	}
	if baseline.AssignedTo != "research_coding_agent" || gapDebug.AssignedTo != "research_coding_agent" {
		t.Fatalf("paper debugging was not routed to research coding agent")
	}
	if !containsArtifact(baseline.OutputArtifacts, "paper_debug_report") || !containsArtifact(compare.RequiredArtifacts, "paper_debug_report") {
		t.Fatalf("baseline debug evidence is not propagated")
	}
	if !containsArtifact(gapDebug.RequiredArtifacts, "comparison_report") || !containsArtifact(gapDebug.OutputArtifacts, "rerun_metrics") {
		t.Fatalf("result-gap debug contracts are incomplete: %#v", gapDebug)
	}
	if len(visualize.Dependencies) != 1 || visualize.Dependencies[0] != gapDebug.ID || !containsArtifact(visualize.RequiredArtifacts, "rerun_metrics") {
		t.Fatalf("visualization does not consume rerun evidence: %#v", visualize)
	}
	if !containsArtifact(rubric.RequiredArtifacts, "parsed_paper") || !containsArtifact(rubric.OutputArtifacts, "claim_rubric") {
		t.Fatalf("claim rubric contract is incomplete: %#v", rubric)
	}
	if len(evidence.Dependencies) != 2 || evidence.Dependencies[0] != rubric.ID || evidence.Dependencies[1] != visualize.ID {
		t.Fatalf("claim graph is not the final evidence join: %#v", evidence.Dependencies)
	}
	for _, artifact := range []string{"claim_rubric", "run_metrics", "comparison_report", "rerun_metrics", "result_plot"} {
		if !containsArtifact(evidence.RequiredArtifacts, artifact) {
			t.Fatalf("claim graph is missing required evidence %s: %#v", artifact, evidence.RequiredArtifacts)
		}
	}
	if !containsArtifact(evidence.OutputArtifacts, "claim_evidence_graph") || !containsArtifact(evidence.OutputArtifacts, "claim_verification_report") {
		t.Fatalf("claim graph outputs are incomplete: %#v", evidence.OutputArtifacts)
	}
}

type surveyResponse string

func (s surveyResponse) Generate(context.Context, []*schema.Message, ...model.Option) (*schema.Message, error) {
	return schema.AssistantMessage(string(s), nil), nil
}

func TestSurveyRejectsExecution(t *testing.T) {
	intent := models.IntentContext{IntentType: "General", RawIntent: "只调研文献，对比方法局限，无需编写或运行代码。"}
	for _, typ := range []string{"generate_code", "resolve_dependencies", "prepare_runtime", "install_dependencies",
		"execute_code", "paper_code_execute", "fix_and_rerun", "benchmark_adapter_generate", "benchmark_execute", "benchmark_validate"} {
		if validateAgentPlannedNodes(intent, []*models.TaskNode{{Type: typ, AssignedTo: "general_agent"}}) == nil {
			t.Errorf("accepted %s", typ)
		}
	}
	for _, agent := range []string{"sandbox_agent", "coder_agent", "research_coding_agent"} {
		nodes := []*models.TaskNode{{Type: "general_process", AssignedTo: agent}}
		if validateAgentPlannedNodes(intent, nodes) == nil {
			t.Errorf("accepted %s", agent)
		}
		if err := validateAgentPlannedNodes(models.IntentContext{IntentType: "General", RawIntent: "整理笔记"}, nodes); err != nil {
			t.Errorf("unrelated General rejected: %v", err)
		}
	}
	if err := validateAgentPlannedNodes(intent, buildGeneralNodesV2(intent)); err != nil {
		t.Fatal(err)
	}
	reply := surveyResponse(`{"nodes":[{"ref":"gen","type":"generate_code","assigned_to":"coder_agent"}]}`)
	plan, err := NewPlannerWithModel(reply).BuildPlan(t.Context(), intent)
	if err != nil || plan.PlanningSource != "template_fallback" || len(plan.Nodes) != 2 ||
		plan.Nodes[0].Type != "general_research" || plan.Nodes[1].Type != "general_synthesis" {
		t.Fatalf("expected survey fallback, got %+v, err=%v", plan, err)
	}
}

func TestStructuredPaperBypassesModelAndFreezesBeforeExecution(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); http.Error(w, "unexpected", 400) }))
	defer server.Close()
	t.Setenv("OPENAI_API_KEY", "mock")
	t.Setenv("OPENAI_BASE_URL", server.URL)
	p := NewPlanner()
	for _, entities := range []map[string]any{
		{"preferred_repo_url": "https://github.com/example/example"},
		{"needs_ablation": true}, {"needs_fix": true}, {"needs_plot": true},
		{"uploaded_files": []string{"paper.pdf"}}, {"smoke_reproduction": true},
	} {
		plan, err := p.BuildPlan(t.Context(), models.IntentContext{IntentType: "Paper_Reproduction", RawIntent: "复现算法", Entities: entities})
		if err != nil {
			t.Fatal(err)
		}
		if calls.Load() != 0 {
			t.Fatal("structured request used model")
		}
		b, _ := json.Marshal(plan)
		var src struct {
			Source string `json:"planning_source"`
		}
		if json.Unmarshal(b, &src) != nil || src.Source != "template" {
			t.Fatalf("missing template source %v", src)
		}
		byType := map[string]*models.TaskNode{}
		for _, n := range plan.Nodes {
			byType[n.Type] = n
		}
		rubric := byType["claim_rubric_extract"].ID
		if !containsArtifact(byType["paper_code_execute"].Dependencies, rubric) || containsArtifact(byType["repo_discovery"].Dependencies, rubric) {
			t.Fatal("rubric edge misplaced")
		}
	}
}
func TestFullReproductionClassification(t *testing.T) {
	for raw, want := range map[string]string{"不要跑 WMT14 完整训练": "auto", "复现论文，切换 full 模式": "full", "完整复现论文": "full", "smoke，不要 full reproduction": "smoke", "do not run WMT14": "auto", "仅 smoke，评估 BLEU": "smoke"} {
		got := buildPaperReproductionInputs(models.IntentContext{RawIntent: raw})
		if got["requested_reproduction_mode"] != want || got["full_reproduction_requested"] != (want == "full") {
			t.Errorf("%s => %v", raw, got)
		}
	}
}

func TestModelAvailabilityAndStructuredConstraints(t *testing.T) {
	if p, err := NewPlannerWithModel(nil).BuildPlan(t.Context(), models.IntentContext{IntentType: "Paper_Reproduction", RawIntent: "完整复现论文"}); err == nil || p != nil {
		t.Error("nil injected model should never be advertised as available")
	}
	for _, raw := range []string{"请不要完整复现，只做 smoke", "不要跑 WMT14 完整训练只做 smoke", "不做全量实验而是采用 smoke", "不执行 full run，使用 smoke", "先 smoke，不要跑全量", "先 smoke，不做完整复现"} {
		if got := DetectReproductionMode(raw); got != "smoke" {
			t.Errorf("%s => %s", raw, got)
		}
	}
	for _, raw := range []string{"不要跑 WMT14 完整训练", "复现论文，不执行 full run", "不要用全量实验"} {
		if got := DetectReproductionMode(raw); got != "auto" {
			t.Errorf("%s => %s", raw, got)
		}
	}
}

func TestGeneratedPaperPlanRequiresRubricBeforeRun(t *testing.T) {
	intent := models.IntentContext{IntentType: "Paper_Reproduction", RawIntent: "复现论文"}
	nodes := buildPaperReproductionNodesV2(intent)
	if err := validateAgentPlannedNodes(intent, nodes); err != nil {
		t.Fatal(err)
	}
	for _, n := range nodes {
		if n.Type == "paper_code_execute" {
			n.Dependencies = n.Dependencies[:1]
		}
	}
	if err := validateAgentPlannedNodes(intent, nodes); err == nil {
		t.Fatal("agent plan could execute before freezing")
	}
}

func TestResearchPhrasingGuardsModelNodes(t *testing.T) {
	for _, raw := range []string{"调研两种方法的差异，无需编写或运行代码", "调研两种方法的差异，无需运行或编写代码", "只做调研，不涉及代码编写和运行"} {
		input := models.IntentContext{IntentType: "General", RawIntent: raw}
		for _, typ := range []string{"generate_code", "install_dependencies", "execute_code"} {
			p := NewPlannerWithModel(surveyResponse(`{"nodes":[{"ref":"task","type":"` + typ + `","assigned_to":"coder_agent"}]}`))
			plan, err := p.BuildPlan(t.Context(), input)
			if err != nil || plan.PlanningSource != "template_fallback" || plan.Nodes[0].Type != "general_research" {
				t.Errorf("%q: unsafe %s: %v %v", raw, typ, plan, err)
			}
		}
	}
}
