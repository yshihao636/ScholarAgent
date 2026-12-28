package planner

import "testing"

func TestExplicitPlannerTaskTypeWinsOverContext(t *testing.T) {
	for _, tc := range []struct{ agent, typ, artifact, want string }{
		{"sandbox_agent", "execute_code", "prepared_runtime", "execute_code"},
		{"sandbox_agent", "prepare_runtime", "requirements", "prepare_runtime"},
		{"coder_agent", "generate_code", "dependency_spec", "generate_code"},
		{"research_coding_agent", "benchmark_execute", "dataset_profile", "benchmark_execute"},
		{"librarian_agent", "general_research", "claim_rubric", "general_research"},
		{"data_agent", "paper_compare", "claim_evidence_graph", "paper_compare"},
		{"data_agent", "result_visualization", "benchmark_report", "result_visualization"},
		{"sandbox_agent", "", "prepared_runtime", "prepare_runtime"},
		{"sandbox_agent", "paper_parse", "prepared_runtime", "prepare_runtime"},
		{"sandbox_agent", "unknown", "prepared_runtime", "prepare_runtime"},
	} {
		bp := plannerNodeBlueprint{AssignedTo: tc.agent, Type: tc.typ, RequiredArtifacts: []string{tc.artifact}}
		if got := normalizePlannerBlueprint(bp); got.Type != tc.want || got.AssignedTo != tc.agent {
			t.Errorf("%s %q with %s: got %s/%s, want %s", tc.agent, tc.typ, tc.artifact, got.AssignedTo, got.Type, tc.want)
		}
	}
}
