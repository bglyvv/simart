"""SİMART tester page as a Hugging Face Space on CPU (Docker SDK, CPU basic: 2 vCPU, 16 GB RAM).

The OPTION kept for later: the default is now the ZeroGPU Space (zerogpu_app.py). Docker Spaces need PRO
(or a paid CPU upgrade) on new accounts; package with package_space.py --target cpu.

Same request path as the Modal demo (llm/serve/shared/serve_core.py: retrieval, prompts, loop guard, rate
limits, feedback records), with the model as a GGUF on CPU (llm/serve/shared/llama_backend.py):

  - one answer at a time; waiting testers see their place in line ("Növbədə: N") and the answer streams in;
  - the GGUF is downloaded at start from a private model repo with the Space secret HF_TOKEN;
  - the model loads in the background, so the page opens at once after a wake-up;
  - feedback goes to /tmp/feedback, and a huggingface_hub.CommitScheduler pushes it to a private dataset
    repo every few minutes (free Spaces have no persistent disk).

Space secrets and variables (README.md, step 5):
  TESTER_CODE (secret, 8+ characters), HF_TOKEN (secret: read the model repo, write the feedback dataset),
  MODEL_REPO, GGUF_FILE, FEEDBACK_REPO (variables), optional ANSWERS_PER_DAY, PER_SESSION_PER_MIN,
  GLOBAL_PER_MIN, N_THREADS, EXACT_DECODING (1 = the eval's rules via logits processors, 0 = llama.cpp's).

Run locally with a fake model (no download, no token): SIMART_FAKE_MODEL=1 python3 llm/serve/hf_space/space_app.py
"""
import hmac
import json
import os
import pathlib
import sys
import threading
import time

HERE = pathlib.Path(__file__).resolve().parent
SHARED = HERE.parent / "shared"
sys.path.insert(0, str(SHARED))
sys.path.insert(0, str(HERE))

import serve_core  # noqa: E402

FEEDBACK_DIR = pathlib.Path(os.environ.get("FEEDBACK_DIR", "/tmp/feedback"))
MODEL_DIR = pathlib.Path(os.environ.get("MODEL_DIR", "/tmp/models"))


def env_int(name, default):
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


class ModelHolder:
    """Loads the model in a background thread; stream() waits for it (telling the page it is loading)."""

    def __init__(self, loader, log=print):
        self.loader, self.log = loader, log
        self.ready = threading.Event()
        self.backend = None
        self.error = None
        threading.Thread(target=self._load, daemon=True).start()

    def _load(self):
        t = time.time()
        try:
            self.backend = self.loader()
            self.ready.set()
            self.log(f"model ready in {time.time() - t:.0f} s")
            if hasattr(self.backend, "warm_prefixes"):
                self.backend.warm_prefixes()
        except Exception as e:   # shown in the Space logs; the page gets "model_error"
            self.error = f"{type(e).__name__}: {e}"
            self.log(f"model load failed: {self.error}")
            self.ready.set()

    def stream(self, messages, audience):
        if not self.ready.is_set():
            yield ("status", "loading")
            self.ready.wait()
        if self.backend is None:
            raise RuntimeError("the model did not load")
        yield from self.backend.stream(messages, audience)


def real_loader(log=print):
    from huggingface_hub import hf_hub_download

    import llama_backend
    path = hf_hub_download(os.environ["MODEL_REPO"], os.environ["GGUF_FILE"], token=os.environ.get("HF_TOKEN"),
                           local_dir=str(MODEL_DIR))
    log(f"model file ready: {pathlib.Path(path).name} ({pathlib.Path(path).stat().st_size / 2**30:.1f} GiB)")
    return llama_backend.LlamaBackend.load(path, n_threads=env_int("N_THREADS", 2),
                                           exact=os.environ.get("EXACT_DECODING", "1") != "0", log=log)


class FakeBackend:
    """For a local look at the page and the tests: answers with a placeholder, slowly, token by token."""

    def __init__(self, delay=0.05):
        self.delay = delay

    def stream(self, messages, audience=None):
        words = "SAXTA cavab (fake backend), yoxlama üçündür.".split()
        for i, w in enumerate(words):
            time.sleep(self.delay)
            yield ("token", w if i == 0 else " " + w)
        yield ("end", (" ".join(words), "stop", self.delay * len(words)))


def feedback_store(log=print):
    """-> (FeedbackStore, scheduler or None): hf_feedback.feedback_store on FEEDBACK_DIR (shared with ZeroGPU)."""
    import hf_feedback
    return hf_feedback.feedback_store(FEEDBACK_DIR, log=log)


def create_app(holder, store, code, limiter=None, queue=None, log=print):
    from fastapi import Body, FastAPI, Header
    from fastapi.responses import HTMLResponse, JSONResponse, StreamingResponse

    service = serve_core.Service(generate=None, store=store, limiter=limiter or serve_core.RateLimiter(
        per_session_per_min=env_int("PER_SESSION_PER_MIN", 6), global_per_min=env_int("GLOBAL_PER_MIN", 30),
        per_day=env_int("ANSWERS_PER_DAY", 300)), log=log)
    queue = queue if queue is not None else serve_core.GenerationQueue()   # an empty queue is falsy
    page = serve_core.PAGE_FILE.read_text(encoding="utf-8").replace("__BACKEND__", "cpu")
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    def allowed(given):
        return len(code) >= 8 and hmac.compare_digest((given or "").encode(), code.encode())

    def denied():
        return JSONResponse({"error": "bad_code"}, status_code=401)

    @api.get("/", response_class=HTMLResponse)
    def index():
        return HTMLResponse(page, headers={"Cache-Control": "no-store", "X-Robots-Tag": "noindex"})

    @api.post("/api/start")
    def start(x_tester_code: str = Header(default="")):
        if not allowed(x_tester_code):
            return denied()
        return {"ok": True, "ready": holder.ready.is_set() and holder.backend is not None, "waiting": len(queue)}

    @api.post("/api/ask")
    def ask(body: dict = Body(default={}), x_tester_code: str = Header(default=""),
            x_session: str = Header(default="")):
        if not allowed(x_tester_code):
            return denied()
        err, ctx = service.prepare(body.get("audience"), body.get("question"), body.get("history") or [],
                                   x_session[:64], body.get("previous_id"))
        if err:
            return JSONResponse({"error": err[1]}, status_code=err[0])
        try:
            ticket = queue.join()
        except serve_core.QueueFull:
            return JSONResponse({"error": "queue_full"}, status_code=429)
        events = serve_core.stream_events(service, ctx, ticket,
                                          lambda msgs: holder.stream(msgs, ctx["audience"]))
        lines = (json.dumps(ev, ensure_ascii=False) + "\n" for ev in events)
        return StreamingResponse(lines, media_type="application/x-ndjson",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    @api.post("/api/feedback")
    def feedback(body: dict = Body(default={}), x_tester_code: str = Header(default="")):
        if not allowed(x_tester_code):
            return denied()
        status, out = service.rate(body.get("id"), body.get("rating"), body.get("comment", ""))
        return JSONResponse(out, status_code=status)

    @api.get("/healthz")
    def health():
        return {"ok": True}

    return api


def main():
    import uvicorn
    fake = os.environ.get("SIMART_FAKE_MODEL") == "1"
    code = os.environ.get("TESTER_CODE", "")
    if len(code) < 8:
        print("TESTER_CODE is missing or shorter than 8 characters: every request will be refused")
    holder = ModelHolder(FakeBackend if fake else real_loader)
    store, _sched = feedback_store()
    app = create_app(holder, store, code)
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", 7860)), log_level="warning")


if __name__ == "__main__":
    main()
