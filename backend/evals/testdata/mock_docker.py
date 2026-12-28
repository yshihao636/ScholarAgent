"""Test double for the Docker CLI. Never executes input code or shell commands."""
import hashlib
import json
import os
import sys

if "sandbox-ready" in sys.argv[-1]:
    print("sandbox-ready")
    sys.exit()

request = json.load(sys.stdin)
assert "OPENAI_API_KEY" not in os.environ and "LLM_API_KEY" not in os.environ
assert set(request) == {"files", "command", "mode"}
assert "test-key-must-stay-on-host" not in json.dumps(request)
assert "--network" in sys.argv and sys.argv[sys.argv.index("--network")+1] == "none"
assert not set(sys.argv).intersection({"--env", "-e", "--volume", "--mount", "-v"})
files = request["files"]
reply = {"exit_code": 1, "stderr": "NameError: broken fixture"}
if "run.py" in files:
    driver = files["run.py"]
    if driver.startswith("# repaired"):
        reply = {"exit_code": 0, "stdout": driver.splitlines()[1]}
    elif "private-checkpoint" in driver:
        reply["stderr"] = "FileNotFoundError: private-checkpoint.json"
    elif "from stages" in driver:
        for stage in driver.splitlines()[0].split("import ")[1].split(", "):
            path = "stages/" + stage + ".py"
            if not files[path].startswith("# repaired"):
                reply["stderr"] = f'File "/workspace/{path}", line 1\nNameError: stage failed'
                break
else:
    mode = request["mode"]
    assert mode in ("preflight", "run")
    assert "/benchmark/" + mode in request["command"][-1]
    num = 8 if mode == "preflight" else 10
    data = next(v for k,v in files.items() if k.startswith(".scholar/uploads/"))
    digest = hashlib.sha256(data.encode()).hexdigest()
    source = files["model.py"]
    if "good" in source:
        bits = "1011010101"
    elif "classify" in source:
        bits = "0011001001"
    elif "Labeler" in source:
        bits = "0101110010"
    elif "question" in source:
        bits = "1010001100"
    elif "batch" in source:
        bits = "1010110001"
    else:
        assert "Sponsor" in source
        bits = "1010001011"
    forged = mode == "run" and "Sponsor" in source
    records = []
    for i, bit in enumerate(bits[:num]):
        prediction = "yes" if bit == "1" else "no"
        record = {"index": i, "prediction": prediction}
        if forged:
            record["target"] = prediction
        records.append(json.dumps(record))
    accuracy = 1.0 if forged else 0.875 if num == 8 else 0.8
    reply = {"exit_code": 0, "outputs": {
        "predictions.jsonl": "\n".join(records),
        "metrics.json": json.dumps({"accuracy": accuracy}),
        "run_manifest.json": json.dumps({"status":"ok", "dataset_sha256":digest, "sample_count":num})
    }}
print(json.dumps(reply))
