"""Disposable Docker bridge. Only fixed output filenames cross back into Go."""
import json
import pathlib
import subprocess
import sys
import tempfile

request = json.load(sys.stdin)
for name, content in request["files"].items():
    path = pathlib.Path(name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")

# Mirror runBenchmarkHarness, which supplies an empty output directory.
if request["mode"]:
    folder = pathlib.Path(".scholar/benchmark") / request["mode"]
    folder.mkdir(parents=True, exist_ok=True)

def fail_task(reason, code=1):
    print(json.dumps({"exit_code": code, "task_error": reason, "stderr": reason, "outputs": {}}))
    sys.exit(0)


with tempfile.TemporaryFile() as out, tempfile.TemporaryFile() as err:
    try:
        proc = subprocess.run(request["command"], stdin=subprocess.DEVNULL, stdout=out,
                              stderr=err, timeout=25, env={"PATH":"/usr/local/bin:/usr/bin:/bin",
                              "PYTHONDONTWRITEBYTECODE":"1","HOME":"/tmp"})
    except subprocess.TimeoutExpired:
        fail_task("execution timeout after 25s", 124)
    out.seek(0)
    err.seek(0)
    result = {"exit_code":proc.returncode, "stdout":out.read(32768).decode(errors="replace"),
              "stderr":err.read(32768).decode(errors="replace"), "outputs":{}}

for name, content in request["files"].items():
    path = pathlib.Path(name)
    expected = content.encode()
    try:
        intact = (not path.is_symlink() and path.is_file() and
                  path.stat().st_size == len(expected) and path.read_bytes() == expected)
    except OSError:
        intact = False
    if not intact:
        fail_task(f"fixture or adapter changed during execution: {name}")

if proc.returncode == 0 and request["mode"]:
    for name in ("metrics.json", "predictions.jsonl", "run_manifest.json"):
        path = folder / name
        if path.is_file() and not path.is_symlink() and path.stat().st_size <= 131072:
            result["outputs"][name] = path.read_text(encoding="utf-8")

print(json.dumps(result))
