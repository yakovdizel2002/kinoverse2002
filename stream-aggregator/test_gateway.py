"""Run with REDIS_SERVER set to a local redis-server binary and gateway npm ci installed."""
import json
import os
import socket
import subprocess
import tempfile
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor

import httpx


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


calls = []
class Worker(BaseHTTPRequestHandler):
    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        calls.append(data["source"])
        time.sleep(.25 if data["source"] == "fast" else 1.2)
        self.send_response(200)
        self.end_headers()
        try:
            self.wfile.write(json.dumps({"streamUrl":"https://example.org/"+data["source"]+".mp4"}).encode())
        except ConnectionError:
            pass  # The SSE client deliberately disconnected.


def wait_for(check):
    for _ in range(100):
        try:
            if check():
                return
        except (OSError, httpx.TransportError):
            pass
        time.sleep(.1)
    raise AssertionError("Timeout waiting for " + repr(check))


def exists(key):
    with socket.create_connection(("127.0.0.1", redis_port), 1) as sock:
        sock.sendall(f"EXISTS video:{key}\r\n".encode())
        return sock.recv(32).startswith(b":1")


if __name__ == "__main__":
    worker = ThreadingHTTPServer(("127.0.0.1", 0), Worker)
    threading.Thread(target=worker.serve_forever, daemon=True).start()
    redis_port, gateway_port = port(), port()
    env = dict(os.environ, REDIS_URL=f"redis://127.0.0.1:{redis_port}",
               PYTHON_WORKER_URL=f"http://127.0.0.1:{worker.server_port}",
               PORT=str(gateway_port), ALLOW_OPTIONAL_PROXY="1")
    gateway = subprocess.Popen(["node", "server.js"], env=env,
                               cwd=Path(__file__).parent / "node-gateway")
    redis = None
    with tempfile.TemporaryDirectory() as tmp, httpx.Client(
        base_url=f"http://127.0.0.1:{gateway_port}", trust_env=False
    ) as client:
        try:
            wait_for(lambda: client.get("/health").is_success)
            def get(key, sources=("fast",)):
                data = [{"source":s, "url":"https://example.org/"+s} for s in sources]
                return client.get("/video/"+key, params={"sources":json.dumps(data)}).raise_for_status().json()

            with ThreadPoolExecutor(2) as pool:
                assert len(list(pool.map(get, ["same", "same"]))) == 2
            assert calls == ["fast"], calls
            assert client.get("/video/same").json()["cacheHit"]
            for target in ["http://localhost/", "http://127.0.0.1/", "http://[::1]/", "http://10.1.1.1/"]:
                assert client.get("/proxy", params={"url":target}).status_code == 502
            for phase in ["late", "restart"]:
                redis = subprocess.Popen([os.environ.get("REDIS_SERVER","redis-server"),
                    "--port",str(redis_port),"--bind","127.0.0.1","--appendonly","no"],
                    cwd=tmp, stdout=subprocess.DEVNULL)
                wait_for(lambda: not exists(phase))
                def probe():
                    get(phase)
                    return exists(phase)
                wait_for(probe)
                previous = "same" if phase == "late" else "during-outage"
                assert client.get("/video/"+previous).status_code == 200
                wait_for(lambda: exists(previous))
                print(phase, "Redis cache verified")
                redis.terminate()
                redis.wait()
                time.sleep(.4)
                if phase == "late":
                    get("during-outage")
            assert len(get("race", ("fast","slow"))["mirrors"]) == 1
            assert len(client.get("/video/race").json()["mirrors"]) == 1
            wait_for(lambda: len(client.get("/video/race").json()["mirrors"]) == 2)
            items = [{"id":f"item-{i}", "sources":[{"source":"fast","url":"https://example.org"}]}
                     for i in range(15)]
            before = len(calls)
            with client.stream("GET", "/feed-stream", params={"items":json.dumps(items)}) as response:
                wait_for(lambda: len(calls) >= before + 5)
            time.sleep(.6)
            assert len(calls) == before + 5, calls[before:]
            print("singleflight, proxy, winner, hydration and SSE cancellation OK")
        finally:
            gateway.terminate()
            gateway.wait()
            if redis and redis.poll() is None:
                redis.terminate()
                redis.wait()
            worker.shutdown()
