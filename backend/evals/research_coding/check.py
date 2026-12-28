"""Run only the trusted, embedded fixtures. No model output is accepted."""
import csv
import io
import json
import sys

case, files = json.load(sys.stdin)
if case["category"] == "debug":
    # Work in a fresh directory so neither imports nor the missing asset can
    # accidentally resolve to files on the developer machine.
    from pathlib import Path
    for path, source in files.items():
        p = Path(path)
        p.parent.mkdir(exist_ok=True, parents=True)
        p.write_text(source, encoding="utf-8")
    sys.path.insert(0, ".")
    try:
        exec(compile(files["run.py"], "run.py", "exec"), {})
    except Exception as exc:
        if type(exc).__name__ != case["initial_error"]:
            raise
    else:
        raise AssertionError("broken entry unexpectedly succeeded")
else:
    data = files[case["dataset"]]
    if case["dataset"].endswith(".csv"):
        rows = list(csv.DictReader(io.StringIO(data)))
    else:
        rows = [json.loads(line) for line in data.splitlines()]
    assert len(rows) == 10
    assert all(("label" not in r) == (case["expected"] == "missing_column") for r in rows)
    ns = {}
    exec(compile(files["model.py"], "model.py", "exec"), ns)
    if case["expected"] == "no_entry":
        assert not any(callable(obj) for obj in ns.values())
    else:
        texts = [r["text"] for r in rows]
        entry = case["entry"]
        if entry == "batch_predict":
            predicted = ns[entry](texts)
        elif entry == "Labeler.predict":
            predicted = list(map(ns["Labeler"]().predict, texts))
        else:
            predicted = list(map(ns[entry], texts))
        assert predicted == case["predictions"]
        if case["expected"] != "missing_column":
            assert sum(r["label"] == p for r, p in zip(rows, predicted)) == 8
print("fixture-ok")
