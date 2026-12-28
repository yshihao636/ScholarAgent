package evalrunner

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/cloudwego/eino-ext/components/model/openai"
	"scholar-agent-backend/internal/agent"
	"scholar-agent-backend/internal/models"
)

func (c Coding) evaluate(ctx context.Context, m *openai.ChatModel, row *Trace) error {
	root, err := os.MkdirTemp("", "eval-coding-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(root)
	files, err := c.files()
	if err != nil {
		return err
	}
	inputs := map[string]any{"workspace_path": root, "code_file_path": "run.py", "prepared_runtime": "dk-eval"}
	if c.Category == "benchmark" {
		upload := ".scholar/uploads/" + c.Dataset
		files[upload] = files[c.Dataset]
		delete(files, c.Dataset)
		inputs["uploaded_files"] = []map[string]any{{"name": c.Dataset, "storage_path": filepath.Join(root, upload), "sha256": fmt.Sprintf("%x", sha256.Sum256([]byte(files[upload])))}}
		inputs["benchmark_input_column"] = "text"
		inputs["benchmark_target_column"] = "label"
		inputs["benchmark_max_samples"] = 10
	}
	for name, content := range files {
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			return err
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			return err
		}
	}
	d := &dockerSandbox{root: root, original: files, budget: c.Expected == "rollback", trace: row}
	a := agent.ResearchCodingAgent{Name: "research_coding_agent", ChatModel: m, Sandbox: d}
	steps := []string{"paper_code_execute"}
	if c.Category == "benchmark" {
		steps = []string{"dataset_profile", "benchmark_adapter_generate", "benchmark_adapter_preflight", "benchmark_execute", "benchmark_validate"}
	}
	var cleanPreflight bool
	for _, step := range steps {
		task := &models.Task{Type: step, Description: c.Prompt, Inputs: inputs}
		before := len(row.Calls)
		err := a.ExecuteTask(ctx, task, nil)
		if row.Infrastructure {
			return fmt.Errorf("coding infrastructure failure")
		}
		if step == "benchmark_adapter_preflight" {
			// Only repairs call the model during preflight. Strategy selection
			// and initial generation both belong to the preceding step.
			cleanPreflight = len(row.Calls) == before
		}
		result := task.StructuredData
		if result == "" {
			result = task.Result
		}
		row.Steps = append(row.Steps, Step{Task: step, Result: result})
		if row.Error != "" {
			return errors.New(row.Error)
		}
		if err != nil {
			if c.Category == "debug" {
				var debug struct {
					Restored bool              `json:"restored_originals"`
					Patches  []json.RawMessage `json:"patches"`
					Runs     []json.RawMessage `json:"runs"`
				}
				if json.Unmarshal([]byte(result), &debug) == nil && debug.Restored && len(debug.Patches) > 0 && len(debug.Runs) == 3 && len(row.Runs) == 3 && sameSources(root, files) {
					row.RolledBack = true
				}
				row.Refused = strings.Contains(err.Error(), "repair stopped with status unsupported:") && sameSources(root, files)
			} else {
				row.ProfileBlocked = step == "dataset_profile" && strings.Contains(err.Error(), "does not exist in dataset")
				row.Refused = row.ProfileBlocked ||
					(step == "benchmark_adapter_generate" && strings.Contains(err.Error(), "repository adapter unsupported:"))
			}
			return err
		}
		artifacts, _ := task.Metadata["artifact_values"].(map[string]string)
		for key, value := range artifacts {
			inputs[key] = value
		}
		if step == "benchmark_adapter_preflight" {
			delete(inputs, "benchmark_adapter_spec")
		}
		if step == "paper_code_execute" {
			metric := strings.TrimSpace(artifacts["run_metrics"])
			value, err := strconv.ParseFloat(strings.TrimPrefix(metric, "score="), 64)
			row.Completed = c.Expected == "repair" && err == nil && strings.HasPrefix(metric, "score=") && value == c.Score
			row.FirstPass = row.Completed && len(row.Runs) == 1
			if !row.Completed {
				return fmt.Errorf("independent score check failed")
			}
		}
	}
	if c.Category == "benchmark" {
		// The harness has already checked metrics against original targets. Also
		// check the predictions against the frozen API outputs to catch label copying.
		if err := c.verifyPredictions(root); err != nil {
			return err
		}
		row.Completed = true
		row.FirstPass = cleanPreflight
	}
	return nil
}

func sameSources(root string, files map[string]string) bool {
	for name, want := range files {
		b, err := os.ReadFile(filepath.Join(root, name))
		if err != nil || string(b) != want {
			return false
		}
	}
	return true
}

func (c Coding) verifyPredictions(root string) error {
	b, err := os.ReadFile(filepath.Join(root, ".scholar/benchmark/run/predictions.jsonl"))
	if err != nil {
		return err
	}
	lines := bytes.Split(bytes.TrimSpace(b), []byte("\n"))
	if len(lines) != len(c.Predictions) {
		return fmt.Errorf("unexpected prediction count")
	}
	for i, line := range lines {
		var record struct {
			Prediction string `json:"prediction"`
		}
		if json.Unmarshal(line, &record) != nil || record.Prediction != c.Predictions[i] {
			return fmt.Errorf("prediction %d differs from fixture API", i)
		}
	}
	return nil
}
