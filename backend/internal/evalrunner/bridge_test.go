package evalrunner

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Optional integration check with a fixed, trusted script. No model client.
func TestDockerBridgeOutput(t *testing.T) {
	if os.Getenv("SCHOLAR_TEST_EVAL_DOCKER") != "1" {
		t.Skip("requires a local python:3.12-slim image")
	}
	if err := checkDocker(t.Context()); err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	dir := filepath.Join(root, ".scholar", "benchmark")
	if err := os.MkdirAll(filepath.Join(dir, "run"), 0700); err != nil {
		t.Fatal(err)
	}
	const fixture = `import argparse, os, pathlib
p = argparse.ArgumentParser()
p.add_argument("--output-dir")
out = pathlib.Path(p.parse_args().output_dir)
assert os.getuid() == 65532 and "OPENAI_API_KEY" not in os.environ
(out / "metrics.json").write_text("{}")
print("fixture-ok")
`
	if err := os.WriteFile(filepath.Join(dir, "adapter.py"), []byte(fixture), 0600); err != nil {
		t.Fatal(err)
	}
	d := dockerSandbox{root: root, trace: &Trace{}}
	result, err := d.ExecCommandStream(t.Context(), "", []string{"bash", "-lc", "cd /workspace && python3 .scholar/benchmark/adapter.py --output-dir /workspace/.scholar/benchmark/run"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if result.ExitCode != 0 || result.Stdout != "fixture-ok\n" {
		t.Fatalf("bridge failure: %+v", result)
	}
	b, err := os.ReadFile(filepath.Join(dir, "run", "metrics.json"))
	if err != nil || string(b) != "{}" {
		t.Fatal("missing result", err)
	}
}

func TestDockerBridgeTaskFailures(t *testing.T) {
	if os.Getenv("SCHOLAR_TEST_EVAL_DOCKER") != "1" {
		t.Skip("requires local python:3.12-slim")
	}
	for _, tc := range []struct{ name, script, reason string }{
		{"mutation", "open('protected.txt','w').write('changed')", "changed"},
		{"timeout", "import time; time.sleep(27)", "timeout"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			if err := os.WriteFile(filepath.Join(root, "protected.txt"), []byte("fixed"), 0600); err != nil {
				t.Fatal(err)
			}
			row := Trace{Expected: "repair"}
			d := dockerSandbox{root: root, original: map[string]string{"protected.txt": "fixed"}, trace: &row}
			_, err := d.ExecCommandStream(t.Context(), "", []string{"python3", "-c", tc.script}, nil)
			if row.Infrastructure || len(row.Runs) != 1 || err == nil || !strings.Contains(err.Error(), tc.reason) {
				t.Fatalf("infrastructure=%v runs=%d err=%v", row.Infrastructure, len(row.Runs), err)
			}
		})
	}
}
