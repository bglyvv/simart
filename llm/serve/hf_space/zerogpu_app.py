"""SİMART tester page as a Hugging Face Space on ZeroGPU (Gradio SDK 5.50, HF PRO).

Gradio 5.50, not 6: Gradio 6 needs huggingface_hub>=1.16, which the audited transformers 4.52.4 refuses (<1.0);
5.50 runs with the training run's exact transformers/peft versions (space_files_zerogpu/requirements.txt).

The model is the audited setup, with no conversion: Qwen/Qwen3-4B from the Hub plus the facts_run3 LoRA adapter
(unmerged, peft), downloaded at start from the private model repo (MODEL_REPO, folder ADAPTER_PATH) with the
Space secret HF_TOKEN. MODEL_PRECISION=nf4 (default) is the audit's own load (4-bit nf4, fp16 compute); bf16
is the fallback. Generation is llm/serve/shared/hf_backend.py: the eval's settings exactly.

Everything else is the shared request path (llm/serve/shared/serve_core.py): retrieval with the
matches-app_help_v4 check (done when the Space is packaged), the system prompts, the loop guard with the
reviewed fallback sentences, the tester code, rate limits, and feedback records (masked, no identifiers),
pushed to the private dataset by hf_feedback.py. The UI copy comes from page.html (serve_core.page_text).

Why a Gradio UI and not page.html: ZeroGPU charges each GPU call to the visitor who made it, using the
X-IP-Token header that Hugging Face's proxy adds to Gradio's own requests. A plain fetch() from page.html
doesn't carry it, so every answer would be charged to one shared "Space-anonymous" bucket and run out fast.

Only the answer runs on the GPU (gpu_stream, @spaces.GPU with GPU_DURATION seconds): checks, retrieval,
the guard and the feedback write run in the main process, so rate limits and the feedback lock work, and
quota is spent only on generation.

Space secrets: TESTER_CODE (8+ chars), HF_TOKEN (read the model repo, write the feedback dataset), optional
ADMIN_CODE (8+ chars, turns on the compare endpoint). Variables: MODEL_REPO, FEEDBACK_REPO, optional
ADAPTER_PATH (adapter), MODEL_PRECISION (nf4|bf16|fp16; nf4 falls back to bf16 if it fails to load, unless
NF4_FALLBACK=0), BASE_REVISION, GPU_DURATION (40),
ANSWER_CONCURRENCY (2), QUEUE_SIZE (16), PER_SESSION_PER_MIN, GLOBAL_PER_MIN, ANSWERS_PER_DAY.

Local look with a fake model (needs gradio installed; no GPU, no download):
  SIMART_FAKE_MODEL=1 TESTER_CODE=localtest1 python llm/serve/hf_space/zerogpu_app.py
"""
import gc
import hmac
import json
import os
import pathlib
import sys
import time
import traceback

HERE = pathlib.Path(__file__).resolve().parent
SHARED = HERE.parent / "shared"
sys.path.insert(0, str(SHARED))
sys.path.insert(0, str(HERE))

import serve_core  # noqa: E402

UI = serve_core.page_text()
FEEDBACK_DIR = pathlib.Path(os.environ.get("FEEDBACK_DIR", "/tmp/feedback"))
MODEL_DIR = pathlib.Path(os.environ.get("MODEL_DIR", "/tmp/model"))


def env_int(name, default):
    try:
        return int(os.environ.get(name, default))
    except ValueError:
        return default


# ------------------------------------------------------------------ model
class FakeBackend:
    """For a local look and the tests: a placeholder answer, token by token, in the hf_backend event format."""

    def __init__(self, delay=0.0, answer="SAXTA cavab (fake backend), yoxlama üçündür.", finish="stop"):
        self.delay, self.answer, self.finish = delay, answer, finish

    def stream(self, messages):
        words = self.answer.split()
        for i, w in enumerate(words):
            time.sleep(self.delay)
            yield ("token", w if i == 0 else " " + w)
        yield ("stats", {"prompt_tokens": len(messages[0]["content"]) // 3, "answer_tokens": len(words),
                         "seconds": self.delay * len(words), "seconds_to_first_token": self.delay})
        yield ("end", (self.answer, self.finish, self.delay * len(words)))


def where_failed(e):
    """'file.py:line in function' for the innermost frame of e's traceback that isn't in torch/spaces internals,
    so the log says whether 4-bit failed in bitsandbytes, transformers or peft."""
    frames = traceback.extract_tb(e.__traceback__)
    if not frames:
        return "?"
    keep = [f for f in frames if not any(k in f.filename for k in ("/torch/", "/spaces/", "/safetensors/"))]
    f = (keep or frames)[-1]
    parts = pathlib.PurePath(f.filename).parts
    return f"{'/'.join(parts[-2:])}:{f.lineno} in {f.name}"


def load_backend(log=print):
    """-> (backend, precision tag). Downloads only the adapter folder of the private model repo."""
    if os.environ.get("SIMART_FAKE_MODEL") == "1":
        return FakeBackend(delay=0.05), "fake"
    from huggingface_hub import snapshot_download

    import hf_backend
    sub = os.environ.get("ADAPTER_PATH", "adapter").strip("/")
    root = snapshot_download(os.environ["MODEL_REPO"], repo_type="model", allow_patterns=[f"{sub}/*"],
                             token=os.environ.get("HF_TOKEN"), local_dir=str(MODEL_DIR))
    adapter = pathlib.Path(root) / sub
    cfg = json.loads((adapter / "adapter_config.json").read_text(encoding="utf-8"))
    if cfg.get("base_model_name_or_path") != hf_backend.BASE_MODEL:
        raise SystemExit(f"the adapter is for {cfg.get('base_model_name_or_path')}, not {hf_backend.BASE_MODEL}")
    precision = os.environ.get("MODEL_PRECISION", "nf4")
    revision = os.environ.get("BASE_REVISION") or None
    try:
        model, tok = hf_backend.load(adapter, precision, revision=revision, log=log)
    except Exception as e:
        if precision != "nf4" or os.environ.get("NF4_FALLBACK", "1") == "0":
            raise
        # bitsandbytes on the ZeroGPU host is the one part the Mac can't check: fall back to bf16, say so in the
        # log and in every feedback record's adapter tag (and in compare_space.py's summary)
        log(f"4-bit load failed ({type(e).__name__}: {str(e)[:200]}; at {where_failed(e)}); loading bf16 instead")
        e = None
        gc.collect()   # let the half-built 4-bit model go before the bf16 copy is read
        model, tok = hf_backend.load(adapter, "bf16", revision=revision, log=log)
        precision = "bf16, nf4 failed"
    return hf_backend.HFBackend(model, tok, log=log), precision


def gpu_function(backend, duration):
    """The one GPU call: a generator, so tokens stream to the page. @spaces.GPU only where `spaces` exists."""
    def gpu_stream(messages):
        yield from backend.stream(messages)
    try:
        import spaces
    except ImportError:
        return gpu_stream
    return spaces.GPU(duration=duration)(gpu_stream)


def is_quota_error(e):
    return "quota" in type(e).__name__.lower() or "quota" in str(e).lower() or "gpu limit" in str(e).lower()


# ------------------------------------------------------------------ the request path (no Gradio in here)
class Tester:
    """What the UI events call. gpu_stream(messages) yields ("token", s), ("stats", d), ("end", (text, fin, s))."""

    def __init__(self, gpu_stream, store, code, admin_code="", limiter=None, admin_limiter=None,
                 adapter_tag=serve_core.ADAPTER_TAG, log=print):
        self.gpu_stream, self.code, self.admin_code, self.log = gpu_stream, code, admin_code, log
        self.service = serve_core.Service(None, store, limiter=limiter or serve_core.RateLimiter(
            per_session_per_min=env_int("PER_SESSION_PER_MIN", 6), global_per_min=env_int("GLOBAL_PER_MIN", 30),
            per_day=env_int("ANSWERS_PER_DAY", 300)), log=log, adapter_tag=adapter_tag)
        self.admin = serve_core.Service(None, store, index=self.service.index, limiter=admin_limiter or
                                        serve_core.RateLimiter(per_session_per_min=30, global_per_min=30,
                                                               per_day=200), log=log, adapter_tag=adapter_tag)

    @staticmethod
    def _ok(secret, given):
        return len(secret) >= 8 and hmac.compare_digest(str(given or "").encode(), secret.encode())

    def login(self, code):
        """-> (authed, message)."""
        return (True, "") if self._ok(self.code, code) else (False, UI["badCode"])

    def answer(self, question, audience, history, last_id, authed, session_key):
        """Yields (chat, history, last_id, status). chat is the Chatbot's list of {"role", "content"}."""
        history = list(history or [])
        question = str(question or "").strip()
        if not authed:
            yield history, history, last_id, UI["badCode"]
            return
        err, ctx = self.service.prepare(audience, question, history, session_key, last_id)
        if err:
            yield history, history, last_id, UI.get(err[1], UI["error"])
            return
        chat = history + [{"role": "user", "content": question}, {"role": "assistant", "content": ""}]
        yield chat, history, last_id, UI["wait"]
        final, shown = None, ""
        try:
            for kind, value in self.gpu_stream(ctx["messages"]):
                if kind == "token":
                    shown += value
                    chat = chat[:-1] + [{"role": "assistant", "content": shown}]
                    yield chat, history, last_id, UI["writing"]
                elif kind == "end":
                    final = value
            if final is None:
                raise RuntimeError("the model stream ended without a result")
        except Exception as e:   # the question text never goes to the log
            self.log(f"model call failed: {type(e).__name__}")
            yield history, history, last_id, UI["gpu_quota"] if is_quota_error(e) else UI["error"]
            return
        out = self.service.finish(ctx, *final)
        history = history + [{"role": "user", "content": question}, {"role": "assistant", "content": out["answer"]}]
        yield history, history, out["id"], UI["rated_last"]

    def rate(self, rating, comment, last_id, authed):
        if not authed or not last_id:
            return UI["error"]
        status, _ = self.service.rate(last_id, rating, comment or "")
        return UI["thanks"] if status == 200 else UI["error"]

    def compare(self, admin_code, payload):
        """For llm/serve/hf_space/compare_space.py: one test question through the same path, nothing stored.
        payload is JSON {"audience", "question", "history"}. -> JSON string."""
        if not self._ok(self.admin_code, admin_code):
            return json.dumps({"error": "bad_code"})
        try:
            p = json.loads(payload)
        except (TypeError, ValueError):
            return json.dumps({"error": "bad_request"})
        err, ctx = self.admin.prepare(p.get("audience"), p.get("question"), p.get("history") or [], "compare")
        if err:
            return json.dumps({"error": err[1]})
        final, stats = None, {}
        try:
            for kind, value in self.gpu_stream(ctx["messages"]):
                if kind == "stats":
                    stats = value
                elif kind == "end":
                    final = value
        except Exception as e:
            return json.dumps({"error": "gpu_quota" if is_quota_error(e) else "model_error",
                               "detail": f"{type(e).__name__}: {str(e)[:300]}"})
        text, fin, secs = final
        shown, reasons = serve_core.guard(text, fin, ctx["audience"])
        return json.dumps(dict(stats, answer=text, shown=shown, guard=reasons, finish_reason=fin,
                               seconds=round(secs, 2), adapter=self.admin.adapter_tag,
                               sections=[s.title for s in ctx["sections"]]), ensure_ascii=False)


# ------------------------------------------------------------------ Gradio UI
def build_ui(gr, tester):
    """The same elements as page.html: test/privacy note, code, audience switch, "Yeni söhbət", streaming
    answers, 👍/👎 and a comment for the latest answer. Every text is from page.html."""
    audiences = [(UI[f"audience_{a}"], a) for a in serve_core.AUDIENCES]
    with gr.Blocks(title=UI["title"]) as demo:
        gr.Markdown(f"## {UI['title']}")
        gr.Markdown(UI["note"])
        authed = gr.State(False)
        history = gr.State([])
        last_id = gr.State(None)
        rating = gr.State(None)
        with gr.Column(visible=True) as login_col:
            code = gr.Textbox(label=UI["label_code"], type="password")
            enter = gr.Button(UI["button_enter"], variant="primary")
            login_msg = gr.Markdown("")
        with gr.Column(visible=False) as chat_col:
            with gr.Row():
                aud = gr.Dropdown(choices=audiences, value="parent", label=UI["label_aud"])
                reset = gr.Button(UI["button_reset"])
            gr.Markdown(UI["speed_gpu"])
            chat = gr.Chatbot(value=[], type="messages", height=420, show_label=False)
            with gr.Row():
                q = gr.Textbox(placeholder=UI["placeholder_q"], show_label=False, lines=2, max_length=500,
                               scale=4)
                send = gr.Button(UI["button_send"], variant="primary", scale=1)
            status = gr.Markdown("")
            with gr.Row():
                up = gr.Button("👍")
                down = gr.Button("👎")
                comment = gr.Textbox(placeholder=UI["comment"], show_label=False, max_length=500, scale=3)
                save = gr.Button(UI["save"])
            rated = gr.Markdown("")

        def do_login(c):
            ok, msg = tester.login(c)
            return ok, gr.update(visible=not ok), gr.update(visible=ok), msg, ""

        def do_reset():
            return [], [], None, "", "", None

        def do_answer(question, audience, hist, last, ok, request: gr.Request):
            key = getattr(request, "session_hash", None) or "-"
            for c, h, lid, st in tester.answer(question, audience, hist, last, ok, key):
                yield c, h, lid, st, "", "", None

        def pick(kind):
            def f(cmt, last, ok):
                return kind, tester.rate(kind, cmt, last, ok)
            return f

        def do_save(kind, cmt, last, ok):
            return tester.rate(kind, cmt, last, ok) if kind else ""

        hidden = dict(show_api=False)   # Gradio 5: kept out of the API page (still checked server-side)
        enter.click(do_login, [code], [authed, login_col, chat_col, login_msg, code], **hidden)
        code.submit(do_login, [code], [authed, login_col, chat_col, login_msg, code], **hidden)
        for ev in (reset.click, aud.change):
            ev(do_reset, None, [chat, history, last_id, status, rated, rating], **hidden)
        answer_io = dict(inputs=[q, aud, history, last_id, authed],
                         outputs=[chat, history, last_id, status, q, rated, rating],
                         concurrency_limit=env_int("ANSWER_CONCURRENCY", 2), concurrency_id="answer", **hidden)
        send.click(do_answer, **answer_io)
        q.submit(do_answer, **answer_io)
        up.click(pick("up"), [comment, last_id, authed], [rating, rated], **hidden)
        down.click(pick("down"), [comment, last_id, authed], [rating, rated], **hidden)
        save.click(do_save, [rating, comment, last_id, authed], [rated], **hidden)

        # compare_space.py's endpoint: a separate admin code (ADMIN_CODE), nothing stored
        admin_in = gr.Textbox(visible=False)
        payload_in = gr.Textbox(visible=False)
        compare_out = gr.Textbox(visible=False)
        compare_btn = gr.Button(visible=False)
        compare_btn.click(tester.compare, [admin_in, payload_in], [compare_out], api_name="compare",
                          concurrency_limit=1, concurrency_id="compare", **hidden)
    demo.queue(max_size=env_int("QUEUE_SIZE", 16), default_concurrency_limit=1)
    return demo


def main():
    log = print
    code = os.environ.get("TESTER_CODE", "")
    admin = os.environ.get("ADMIN_CODE", "")
    if len(code) < 8:
        log("TESTER_CODE is missing or shorter than 8 characters: every login will be refused")
    if admin and len(admin) < 8:
        log("ADMIN_CODE is shorter than 8 characters: the compare endpoint stays off")
    try:
        import spaces  # noqa: F401  before torch, so ZeroGPU can set up CUDA emulation
    except ImportError:
        pass
    backend, precision = load_backend(log)
    gpu_stream = gpu_function(backend, env_int("GPU_DURATION", 40))
    store, _sched = __import__("hf_feedback").feedback_store(FEEDBACK_DIR, log=log)
    tester = Tester(gpu_stream, store, code, admin, adapter_tag=f"{serve_core.ADAPTER_TAG} [{precision}]", log=log)
    import gradio as gr
    build_ui(gr, tester).launch(show_error=False)


if __name__ == "__main__":
    main()
