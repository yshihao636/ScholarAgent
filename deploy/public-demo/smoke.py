"""Exercise the packaged app or an already running keyless container on loopback."""
import http.client
import json
from pathlib import Path
import re
import subprocess
import sys
import time


def check(port):
    host = f"127.0.0.1:{port}"

    def fetch(path, status, media="", payload=None):
        connection = http.client.HTTPConnection(host, timeout=5)
        try:
            headers = {"Origin": "http://" + host, "Content-Type": "application/json"}
            connection.request("POST" if payload else "GET", path, payload, headers)
            response = connection.getresponse()
            data = response.read()
            content_type = response.getheader("Content-Type", "")
            print(response.status, path, content_type)
            if response.status != status or media not in content_type or response.getheader("Location"):
                raise RuntimeError(f"unexpected response for {path}")
            return data
        finally:
            connection.close()

    for _ in range(100):
        try:
            health = json.loads(fetch("/api/health", 200, "application/json"))
            if not health["ok"] or health["demo_mode"] != "public_readonly":
                raise RuntimeError("unexpected health response")
            break
        except ConnectionRefusedError:
            time.sleep(0.1)
    else:
        raise RuntimeError("startup timeout")
    html = fetch("/", 200, "text/html")
    for path in ["/index.html", "/case/demo"]:
        if fetch(path, 200, "text/html") != html:
            raise RuntimeError("different SPA index")
    script = re.search(rb'src="(/assets/[^"]+\.js)"', html)
    if not script or not fetch(script[1].decode(), 200, "javascript"):
        raise RuntimeError("missing app asset")
    fetch("/placeholder.txt", 404)
    json.loads(fetch("/api/nonexistent", 404, "application/json"))
    boot = json.loads(fetch("/api/demo/bootstrap", 200, "application/json"))
    if boot["live_llm_enabled"] or len(boot["cases"]) != 3:
        raise RuntimeError("expected offline demo")
    if [case["id"] for case in boot["cases"]] != ["attention", "debug", "benchmark"]:
        raise RuntimeError("unexpected case catalogue")
    for case in boot["cases"]:
        if case["capture_status"] != "captured" or "events" in case or "plan" in case:
            raise RuntimeError("bootstrap must only include captured summaries")
        detail = json.loads(fetch("/api/demo/cases/" + case["id"], 200, "application/json"))
        if (detail["id"] != case["id"] or detail["plan"]["status"] != "completed"
                or not detail["plan"]["nodes"] or detail["events"][-1]["event_type"] != "plan_completed"):
            raise RuntimeError("incomplete snapshot")
    for suite in ("claim_evidence", "research_coding"):
        if boot["eval_summary"][suite]["status"] != "verified":
            raise RuntimeError("missing measured eval")
    result = fetch("/api/plan", 503, "application/json", '{"intent":"test"}')
    if json.loads(result)["code"] != "DEMO_NO_MODEL":
        raise RuntimeError("expected no-key response")
    fetch("/api/execute", 403, "application/json", "{}")


if __name__ == "__main__":
    if len(sys.argv) == 2:
        check(int(sys.argv[1]))
    else:
        env = dict(DEMO_MODE="public_readonly", APP_ADDR="127.0.0.1:18086",
                   GIN_MODE="release", SCHOLAR_DISABLE_FILE_CONFIG="1")
        binary = Path("backend/bin/scholar-agent").resolve()
        with subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL) as process:
            try:
                check(18086)
                if process.poll() is not None:
                    raise RuntimeError("binary exited unexpectedly")
            finally:
                process.terminate()
