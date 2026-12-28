package prompts

import (
	"strings"
	"testing"
)

func TestPlannerBranchContracts(t *testing.T) {
	for _, rule := range []string{
		"only for framework evaluations that run code", "distinct lowercase prefix",
		"coder_agent: generate_code -> p_generated_code",
		"coder_agent: resolve_dependencies(p_generated_code) -> p_dependency_spec",
		"sandbox_agent: prepare_runtime -> p_runtime_session",
		"sandbox_agent: install_dependencies(p_runtime_session, p_dependency_spec) -> p_prepared_runtime",
		"sandbox_agent: execute_code(p_generated_code, p_prepared_runtime) -> p_metrics",
		"data_agent: framework_recommendation", "langchain_metrics", "llamaindex_metrics",
		"two distinct prefixes", "two separate prepare_runtime nodes",
		"general_research (librarian_agent) -> general_synthesis (data_agent)", "no code or sandbox nodes",
	} {
		if !strings.Contains(PlannerAgentSystemPrompt, rule) {
			t.Errorf("missing planner rule %q", rule)
		}
	}
}

func TestClaimObservedValueContract(t *testing.T) {
	rules, example, _ := strings.Cut(ClaimEvidenceSystemPrompt, "Return:")
	if !strings.Contains(rules, "observed_value must be a JSON string") || !strings.Contains(example, `"observed_value": "0.72"`) {
		t.Fatal("claim rules and example must encode numeric observations as strings")
	}
}

func TestBenchmarkManifestContract(t *testing.T) {
	for stage, prompt := range map[string]string{
		"generate": BenchmarkAdapterGenerationUserPrompt("", "", "", ""),
		"repair":   BenchmarkAdapterRepairUserPrompt("", "", "", ""),
	} {
		if !strings.Contains(prompt, `In run_manifest.json, status must be the literal string "ok"`) {
			t.Errorf("%s prompt omits the required manifest status", stage)
		}
	}
}

func TestTaskPromptIsolation(t *testing.T) {
	frameworkCoder := CoderSystemPromptForTask("Framework_Evaluation", "generate_code", "Generate LangChain Benchmark Code", "")
	if !strings.Contains(frameworkCoder, "框架对比 / RAG Benchmark") || strings.Contains(frameworkCoder, "论文复现硬性约束") {
		t.Fatalf("framework coder prompt is not isolated")
	}

	paperCoder := CoderSystemPromptForTask("Paper_Reproduction", "execute_code", "Execute Baseline", "")
	if !strings.Contains(paperCoder, "论文复现硬性约束") || strings.Contains(paperCoder, "框架对比 / RAG Benchmark") {
		t.Fatalf("paper coder prompt is not isolated")
	}

	frameworkReport := DataSystemPromptForTask("Framework_Evaluation", "framework_report", "Generate Benchmark Report", "")
	if !strings.Contains(frameworkReport, "框架对比报告规则") || strings.Contains(frameworkReport, "论文复现报告规则") {
		t.Fatalf("framework data prompt is not isolated")
	}

	paperReport := DataSystemPromptForTask("Paper_Reproduction", "paper_compare", "Compare With Paper Claims", "")
	if !strings.Contains(paperReport, "论文复现报告规则") || strings.Contains(paperReport, "框架对比报告规则") {
		t.Fatalf("paper data prompt is not isolated")
	}

	frameworkResearch := LibrarianSystemPromptForTask("Framework_Evaluation", "framework_research", "Research Candidate Frameworks", "")
	if !strings.Contains(frameworkResearch, "技术框架调研员") || strings.Contains(frameworkResearch, "论文复现分析员") {
		t.Fatalf("framework librarian prompt is not isolated")
	}

	paperParse := LibrarianSystemPromptForTask("Paper_Reproduction", "paper_parse", "Parse Paper", "")
	if !strings.Contains(paperParse, "论文复现分析员") || strings.Contains(paperParse, "技术框架调研员") {
		t.Fatalf("paper librarian prompt is not isolated")
	}
}
