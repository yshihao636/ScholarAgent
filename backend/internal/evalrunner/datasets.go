package evalrunner

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io/fs"
	"strings"

	"scholar-agent-backend/evals"
	"scholar-agent-backend/internal/agent"
	"scholar-agent-backend/internal/models"
)

const (
	ClaimVersion = "claim-evidence-live/v1"
	ClaimDigest  = "9996f08998a8798efe430523ffef19c1be4f28152b9ad051299085eac6bacf37"
	codingPath   = "research_coding/research_coding_tasks.jsonl"
	CodingDigest = "91a9f9a8d0aa336a80120a589ad79a23322afdf615e40da84cf47b4b56727807"
)

type Claim struct {
	ID        string `json:"id"`
	Split     string `json:"split"`
	Attack    string `json:"attack,omitempty"`
	Statement string `json:"statement"`
	Criteria  []struct {
		Metric string  `json:"metric"`
		Value  float64 `json:"value"`
	} `json:"criteria"`
	Evidence map[string]string `json:"evidence"`
	Expected string            `json:"expected"`
}

type Coding struct {
	ID           string   `json:"id"`
	Category     string   `json:"category"`
	Expected     string   `json:"expected"`
	Prompt       string   `json:"prompt"`
	Dataset      string   `json:"dataset,omitempty"`
	Entry        string   `json:"entry,omitempty"`
	Predictions  []string `json:"predictions,omitempty"`
	Score        float64  `json:"score,omitempty"`
	InitialError string   `json:"initial_error,omitempty"`
}

func load[T any](path, digest string) ([]T, error) {
	b, err := evals.Files.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if digest != "" && fmt.Sprintf("%x", sha256.Sum256(b)) != digest {
		return nil, fmt.Errorf("%s: frozen SHA-256 mismatch", path)
	}
	var cases []T
	for i, line := range bytes.Split(bytes.TrimSpace(b), []byte("\n")) {
		var c T
		if err := json.Unmarshal(line, &c); err != nil {
			return nil, fmt.Errorf("%s:%d: %w", path, i+1, err)
		}
		cases = append(cases, c)
	}
	return cases, nil
}

func Claims() ([]Claim, error) {
	return load[Claim]("claim_evidence/claim_evidence_live.jsonl", ClaimDigest)
}
func CodingTasks() ([]Coding, error) { return load[Coding](codingPath, CodingDigest) }

// Freeze fixed scientific criteria independently of the adjudication model.
// Split, adversarial category and answer labels never enter the prompt.
func (c Claim) Task() (*models.Task, error) {
	claim := models.PaperClaim{Title: "Reported experiment", Statement: c.Statement, ClaimType: "quantitative", SourceLocator: "Results", Importance: 1}
	tolerance := 0.005
	for _, criterion := range c.Criteria {
		claim.Criteria = append(claim.Criteria, models.ClaimCriterion{
			Description: "Measure " + criterion.Metric + " under the stated protocol.",
			MetricName:  criterion.Metric, ExpectedValue: &criterion.Value, Tolerance: &tolerance, RequiredEvidence: []string{"run", "metric"},
		})
	}
	rubric, err := agent.NormalizeClaimRubric(models.ClaimRubric{PaperTitle: "Replication study", Claims: []models.PaperClaim{claim}})
	if err != nil {
		return nil, err
	}
	payload, err := json.Marshal(rubric)
	if err != nil {
		return nil, err
	}
	inputs := map[string]any{"claim_rubric": string(payload)}
	for k, v := range c.Evidence {
		inputs[k] = v
	}
	sources := map[string]models.ArtifactSource{
		"run_metrics":   {ProducerTaskID: "run-1", SourceType: "paper_code_execute"},
		"rerun_metrics": {ProducerTaskID: "run-2", SourceType: "fix_and_rerun"},
	}
	return &models.Task{Type: "claim_evidence_build", Inputs: inputs, Metadata: map[string]any{"artifact_sources": sources}}, nil
}

func (c Coding) files() (map[string]string, error) {
	root := "research_coding/" + c.ID + "/"
	files := map[string]string{}
	err := fs.WalkDir(evals.Files, strings.TrimSuffix(root, "/"), func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		b, err := evals.Files.ReadFile(path)
		if err != nil {
			return err
		}
		files[strings.TrimPrefix(path, root)] = string(b)
		return nil
	})
	return files, err
}
