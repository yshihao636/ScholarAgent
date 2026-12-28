package evalrunner

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"scholar-agent-backend/evals"
	"scholar-agent-backend/internal/sandbox"
)

//go:embed container.py
var bridge string

const image = "python:3.12-slim"

func dockerArgs() []string {
	return []string{"run", "--rm", "-i", "--pull=never", "--network", "none", "--cap-drop", "ALL",
		"--security-opt", "no-new-privileges:true", "--pids-limit", "128", "--memory", "1g", "--cpus", "1",
		"--user", "65532:65532", "--read-only", "--tmpfs", "/workspace:rw,nosuid,nodev,noexec,size=16m,mode=1777",
		"--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777", "-w", "/workspace", image, "timeout", "-k", "2", "32",
		"python3", "-I", "-S", "-B", "-c"}
}

func checkDocker(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	const probe = `import os, shutil; assert os.getuid()==65532 and shutil.which("bash") and os.access("/workspace",os.W_OK); print("sandbox-ready")`
	cmd := exec.CommandContext(ctx, "docker", append(dockerArgs(), probe)...)
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	out, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("docker preflight with local %s: %w (%.300s)", image, err, out)
	}
	if strings.TrimSpace(string(out)) != "sandbox-ready" {
		return fmt.Errorf("docker preflight failed")
	}
	return nil
}

// No host volumes, inherited secrets or network. Only the built-in checker can
// use host Python. All code produced by a model takes the Docker-only path below.
func (c Coding) Check(ctx context.Context, kind string) error {
	files, err := c.files()
	if err != nil {
		return err
	}
	checker, err := evals.Files.ReadFile("research_coding/check.py")
	if err != nil {
		return err
	}
	dir, err := os.MkdirTemp("", "eval-fixture-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	input, err := json.Marshal([]any{c, files})
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	switch kind {
	case "local-python":
		cmd = exec.CommandContext(ctx, "python3", "-I", "-S", "-B", "-c", string(checker))
	case "docker":
		cmd = exec.CommandContext(ctx, "docker", append(dockerArgs(), string(checker))...)
	default:
		return fmt.Errorf("unsupported sandbox")
	}
	cmd.Dir = dir
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	cmd.Stdin = bytes.NewReader(input)
	b, err := cmd.CombinedOutput()
	if err != nil {
		return fmt.Errorf("fixture check: %w: %s", err, b)
	}
	if strings.TrimSpace(string(b)) != "fixture-ok" {
		return fmt.Errorf("unexpected fixture response: %s", b)
	}
	return nil
}

type dockerSandbox struct {
	root     string
	original map[string]string
	budget   bool
	trace    *Trace
}

type boundedBuffer struct {
	b bytes.Buffer
}

func (b *boundedBuffer) Bytes() []byte  { return b.b.Bytes() }
func (b *boundedBuffer) String() string { return b.b.String() }
func (b *boundedBuffer) Write(p []byte) (int, error) {
	if b.b.Len()+len(p) > 2<<20 {
		return 0, fmt.Errorf("container output too large")
	}
	return b.b.Write(p)
}

func (d *dockerSandbox) ExecCommandStream(ctx context.Context, _ string, cmd []string, _ func(string, string)) (*sandbox.PythonRunResponse, error) {
	if d.trace.Error != "" {
		return nil, fmt.Errorf("task stopped: %s", d.trace.Error)
	}
	ctx, cancel := context.WithTimeout(ctx, 40*time.Second)
	defer cancel()
	files := map[string]string{}
	for name := range d.original {
		b, err := os.ReadFile(filepath.Join(d.root, name))
		if err != nil {
			return nil, err
		}
		files[name] = string(b)
	}
	mode := ""
	if strings.Contains(strings.Join(cmd, " "), "--output-dir") {
		mode = "run"
		if strings.Contains(strings.Join(cmd, " "), "/benchmark/preflight") {
			mode = "preflight"
		}
		const adapter = ".scholar/benchmark/adapter.py"
		code, err := os.ReadFile(filepath.Join(d.root, adapter))
		if err != nil {
			return nil, err
		}
		files[adapter] = string(code)
	}
	if d.budget && files["run.py"] != d.original["run.py"] {
		return &sandbox.PythonRunResponse{ExitCode: 1, Stderr: "The evaluation driver is immutable. Restore run.py and fix the failing stage."}, nil
	}

	input, err := json.Marshal(map[string]any{"files": files, "command": cmd, "mode": mode})
	if err != nil {
		return nil, err
	}
	run := exec.CommandContext(ctx, "docker", append(dockerArgs(), bridge)...)
	run.Env = []string{"PATH=" + os.Getenv("PATH")}
	run.Stdin = bytes.NewReader(input)
	var output, diagnostic boundedBuffer
	run.Stdout = &output
	run.Stderr = &diagnostic
	if err := run.Run(); err != nil {
		d.trace.Infrastructure = true
		return nil, fmt.Errorf("docker: %w: %.1000s", err, diagnostic.String())
	}
	var reply struct {
		sandbox.PythonRunResponse
		TaskError string            `json:"task_error"`
		Outputs   map[string]string `json:"outputs"`
	}
	if err := json.Unmarshal(output.Bytes(), &reply); err != nil {
		d.trace.Infrastructure = true
		return nil, err
	}
	if d.budget && reply.ExitCode == 0 {
		// Only a failing stage appears in the bounded traceback. Three separate
		// modules must be fixed, so skipping an import cannot pass in two repairs.
		for path, source := range d.original {
			if strings.HasPrefix(path, "stages/") && files[path] == source {
				reply.ExitCode = 1
				reply.Stderr = "Required failing stage was skipped"
				break
			}
		}
	}
	d.trace.Runs = append(d.trace.Runs, json.RawMessage(bytes.Clone(output.Bytes())))
	if reply.TaskError != "" {
		d.trace.Error = reply.TaskError
		return nil, fmt.Errorf("task stopped: %s", reply.TaskError)
	}
	if mode != "" {
		for _, name := range []string{"metrics.json", "predictions.jsonl", "run_manifest.json"} {
			if content, ok := reply.Outputs[name]; ok {
				path := filepath.Join(d.root, ".scholar", "benchmark", mode, name)
				if err := os.WriteFile(path, []byte(content), 0600); err != nil {
					return nil, err
				}
			}
		}
	}
	return &reply.PythonRunResponse, nil
}
