#!/usr/bin/env python3
"""Mac-only checks for the Hugging Face Space: no model, no GPU, no accounts, no network.

  python3 -I -B llm/serve/hf_space/tests/test_space.py

Covers: the two decoding rules against a plain re-implementation of transformers' semantics; the llama
backend with a fake llama_cpp (prompt, settings, prefix states, streaming, the context limit); the Space's
queue and token stream with a fake model, including a second tester waiting ("Növbədə") and a model still
loading; the endpoints with stand-ins for FastAPI; the feedback push with a fake huggingface_hub
CommitScheduler, and the export reading what was pushed; the packaging (exact file list, no archives,
weights, tokens or run folders; the packaged tree rebuilds all 118 test prompts on its own); the Kaggle
notebook (cells parse, the token comes only from Kaggle Secrets and is never printed, the version pin
matches the Space); the page script (node --check) and the Dockerfile.
The shared core's own checks are in llm/serve/modal_demo/tests/test_demo.py (run both).
"""
import ast
import importlib
import json
import pathlib
import random
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import types

HF = pathlib.Path(__file__).resolve().parents[1]
SERVE = HF.parent
LLM = SERVE.parent
REPO = LLM.parent
sys.path.insert(0, str(SERVE / "shared"))
sys.path.insert(0, str(HF))
sys.path.insert(0, str(LLM / "generation"))

import hf_decoding  # noqa: E402
import serve_core  # noqa: E402
import export_feedback  # noqa: E402
from simart_ft.chat import eval_items  # noqa: E402
from simart_ft.split import read_jsonl  # noqa: E402

FAILS = []


def check(cond, msg):
    if not cond:
        FAILS.append(msg)
        print("FAIL:", msg)


# ------------------------------------------------------------------ decoding rules
def ref_rep(ids, scores, p):       # transformers RepetitionPenaltyLogitsProcessor, one row
    out = list(scores)
    for t in set(ids):
        out[t] = out[t] * p if out[t] < 0 else out[t] / p
    return out


def ref_ngram(ids, scores, n):     # transformers NoRepeatNGramLogitsProcessor, one row
    out = list(scores)
    if len(ids) + 1 < n:
        return out
    prev = tuple(ids[len(ids) - n + 1:]) if n > 1 else ()
    for i in range(len(ids) - n + 1):
        if tuple(ids[i:i + n - 1]) == prev:
            out[ids[i + n - 1]] = float("-inf")
    return out


def test_decoding():
    rnd = random.Random(7)
    for trial in range(60):
        vocab, n, p = 12, rnd.choice([1, 2, 3, 4, 24]), 1.1
        ids = [rnd.randrange(vocab) for _ in range(rnd.randrange(1, 40))]
        if trial % 3 == 0:   # plant repeats
            ids += ids[: rnd.randrange(1, 30)]
        rp, ng = hf_decoding.RepetitionPenalty(p), hf_decoding.NoRepeatNGram(n)
        cur = ids[: max(1, len(ids) // 2)]
        while True:      # called step by step like llama-cpp-python, the state carried over
            scores = [rnd.uniform(-3, 3) for _ in range(vocab)]
            want = ref_ngram(cur, ref_rep(cur, scores, p), n)
            got = ng(cur, rp(cur, list(scores)))
            check(got == want, f"decoding differs from transformers (n={n}, len={len(cur)})")
            if len(cur) >= len(ids):
                break
            cur = ids[: len(cur) + rnd.randrange(1, 3)]
    ps = hf_decoding.processors(1.1, 24)
    check([type(x).__name__ for x in ps] == ["RepetitionPenalty", "NoRepeatNGram"], "processor order")
    check(hf_decoding.processors(1.0, 0) == [], "no-op settings should add no processors")


# ------------------------------------------------------------------ the llama backend with a fake llama_cpp
class FakeLlama:
    def __init__(self, answer="Cavab budur.", n_ctx=6144, finish="stop"):
        self.answer, self._n_ctx, self.finish = answer, n_ctx, finish
        self.calls, self.loaded, self.evals = [], [], []

    def n_ctx(self):
        return self._n_ctx

    def tokenize(self, text, add_bos=True, special=False):
        assert add_bos is False and special is True
        return list(text.decode("utf-8"))      # one "token" per character

    def reset(self):
        pass

    def eval(self, toks):
        self.evals.append(len(toks))

    def save_state(self):
        return {"n": self.evals[-1]}

    def load_state(self, s):
        self.loaded.append(s)

    def create_completion(self, prompt, **kw):
        self.calls.append((prompt, kw))
        for i, w in enumerate(self.answer.split(" ")):
            yield {"choices": [{"text": (" " if i else "") + w, "finish_reason": None}]}
        yield {"choices": [{"text": "", "finish_reason": self.finish}]}


def fake_llama_cpp():
    m = types.ModuleType("llama_cpp")

    class LogitsProcessorList(list):
        pass
    m.LogitsProcessorList = LogitsProcessorList
    return m


def test_backend():
    sys.modules["llama_cpp"] = fake_llama_cpp()
    try:
        import llama_backend
        fl = FakeLlama()
        be = llama_backend.LlamaBackend(fl, exact=True, log=lambda m: None)
        be.warm_prefixes()
        check(sorted(be.prefix_states) == sorted(serve_core.AUDIENCES), "one prefix state per audience")
        msgs = [{"role": "system", "content": "S"}, {"role": "user", "content": "Salam"}]
        ev = list(be.stream(msgs, "child_9_11"))
        check([k for k, _ in ev] == ["token", "token", "end"], f"stream events: {ev}")
        text, fin, secs = ev[-1][1]
        check(text == "Cavab budur." and fin == "stop", "final text")
        prompt, kw = fl.calls[-1]
        check("".join(prompt) == llama_backend.prompt_text(msgs), "prompt is the eval's rendering")
        check("".join(prompt).endswith("<|im_start|>assistant\n<think>\n\n</think>\n\n"), "thinking is off")
        check(kw["temperature"] == 0.0 and kw["max_tokens"] == 400 and kw["repeat_penalty"] == 1.0 and kw["stream"],
              f"exact settings: {kw}")
        check([type(x).__name__ for x in kw["logits_processor"]] == ["RepetitionPenalty", "NoRepeatNGram"],
              "processors passed")
        check(fl.loaded and fl.loaded[-1] == be.prefix_states["child_9_11"], "audience prefix state loaded")
        be2 = llama_backend.LlamaBackend(FakeLlama(finish="length"), exact=False, log=lambda m: None)
        ev = list(be2.stream(msgs, "parent"))
        _, kw = be2.llm.calls[-1]
        check(kw["repeat_penalty"] == 1.1 and "logits_processor" not in kw, "approx settings")
        check(ev[-1][1][1] == "length", "token-limit finish passed on")
        small = llama_backend.LlamaBackend(FakeLlama(n_ctx=200), log=lambda m: None)
        try:
            list(small.stream([{"role": "system", "content": "x" * 300}, {"role": "user", "content": "y"}]))
            check(False, "an over-long prompt was accepted")
        except ValueError:
            pass
    finally:
        sys.modules.pop("llama_cpp", None)


# ------------------------------------------------------------------ queue and stream
def test_queue_and_stream(tmp):
    import space_app
    store = serve_core.FeedbackStore(tmp / "fb1")
    svc = serve_core.Service(None, store, log=lambda m: None)
    gate = threading.Event()

    class SlowBackend(space_app.FakeBackend):
        def stream(self, messages, audience=None):
            gate.wait(5)
            yield from super().stream(messages, audience)

    loaded = threading.Event()

    def loader():
        loaded.wait(5)
        return SlowBackend(delay=0.001)

    holder = space_app.ModelHolder(loader, log=lambda m: None)
    q = serve_core.GenerationQueue()
    out = {"a": [], "b": []}

    def run(name, question):
        err, ctx = svc.prepare("parent", question, [], name)
        t = q.join()
        for ev in serve_core.stream_events(svc, ctx, t, lambda m: holder.stream(m, "parent"), poll_s=0.02):
            out[name].append(ev)

    ta = threading.Thread(target=run, args=("a", "Sinifdən necə çıxmaq olar?"))
    ta.start()
    time.sleep(0.1)
    tb = threading.Thread(target=run, args=("b", "Oyunlar harada?"))
    tb.start()
    time.sleep(0.15)
    loaded.set()      # the model finishes loading
    time.sleep(0.05)
    gate.set()
    ta.join(5)
    tb.join(5)
    a, b = [e["type"] for e in out["a"]], [e["type"] for e in out["b"]]
    check(a[:2] == ["start", "loading"] and a[-1] == "done" and "token" in a, f"first tester's events: {a}")
    check(b[0] == "queue" and out["b"][0]["position"] == 1 and b[-1] == "done", f"second tester waited: {b[:3]}")
    toks = "".join(e["text"] for e in out["a"] if e["type"] == "token")
    check(toks == out["a"][-1]["answer"], "streamed text = final answer")
    check(len(q) == 0, "tickets released")
    check(len(list((tmp / "fb1").glob("*/*.json"))) == 2, "both answers logged")

    # a failing model: an error event, the ticket released, nothing logged
    def broken(m):
        raise RuntimeError("boom")
        yield
    err, ctx = svc.prepare("child_6_8", "Salam", [], "c")
    t = q.join()
    ev = list(serve_core.stream_events(svc, ctx, t, broken, poll_s=0.01))
    check(ev[-1] == {"type": "error", "error": "model_error"} and len(q) == 0, f"model error: {ev}")
    # a full line, and a stale ticket dropped
    clock = [0.0]
    q2 = serve_core.GenerationQueue(max_waiting=1, stale_s=10, clock=lambda: clock[0])
    t1, t2 = q2.join(), q2.join()
    try:
        q2.join()
        check(False, "a full queue accepted another")
    except serve_core.QueueFull:
        pass
    clock[0] = 11
    t3 = q2.join()             # t1 and t2 never polled: dropped
    check(t3.position() == 0 and t3.wait(0.01), "stale tickets dropped")
    t3.release()


# ------------------------------------------------------------------ endpoints with stand-ins for FastAPI
def fake_fastapi():
    fa = types.ModuleType("fastapi")
    resp = types.ModuleType("fastapi.responses")

    class FastAPI:
        def __init__(self, **k):
            self.routes = {}

        def _reg(self, method, path):
            def deco(f):
                self.routes[(method, path)] = f
                return f
            return deco

        def get(self, path, **k):
            return self._reg("GET", path)

        def post(self, path, **k):
            return self._reg("POST", path)

    class JSONResponse:
        def __init__(self, content, status_code=200, **k):
            self.content, self.status_code = content, status_code

    class HTMLResponse(JSONResponse):
        pass

    class StreamingResponse:
        def __init__(self, it, media_type=None, headers=None):
            self.it, self.media_type, self.status_code = it, media_type, 200

    fa.FastAPI, fa.Body, fa.Header = FastAPI, (lambda default=None: default), (lambda default=None: default)
    resp.JSONResponse, resp.HTMLResponse, resp.StreamingResponse = JSONResponse, HTMLResponse, StreamingResponse
    return fa, resp


def test_endpoints(tmp):
    import space_app
    fa, resp = fake_fastapi()
    sys.modules["fastapi"], sys.modules["fastapi.responses"] = fa, resp
    try:
        holder = space_app.ModelHolder(lambda: space_app.FakeBackend(delay=0), log=lambda m: None)
        holder.ready.wait(2)
        store = serve_core.FeedbackStore(tmp / "fb2")
        q = serve_core.GenerationQueue(max_waiting=0)
        app = space_app.create_app(holder, store, "kod-12345", queue=q, log=lambda m: None)
        r = app.routes
        page = r[("GET", "/")]()
        check('content="cpu"' in page.content and "__BACKEND__" not in page.content, "page marked as CPU")
        check(r[("POST", "/api/start")]("wrong").status_code == 401, "wrong code accepted")
        check(r[("POST", "/api/start")]("kod-12345")["ready"] is True, "start reports ready")
        res = r[("POST", "/api/ask")]({"audience": "parent", "question": "Salam"}, "kod-12345", "s")
        check(res.media_type == "application/x-ndjson", "ask streams ndjson")
        full = r[("POST", "/api/ask")]({"audience": "parent", "question": "Salam"}, "kod-12345", "s")   # line full
        check(full.status_code == 429 and full.content == {"error": "queue_full"}, "queue_full")
        lines = [json.loads(x) for x in res.it]
        check(lines[0]["type"] == "start" and lines[-1]["type"] == "done", f"stream lines: {lines[:2]}")
        bad = r[("POST", "/api/ask")]({"audience": "teacher", "question": "x"}, "kod-12345", "s")
        check(bad.status_code == 400, "bad audience")
        ok = r[("POST", "/api/feedback")]({"id": lines[-1]["id"], "rating": "up", "comment": ""}, "kod-12345")
        check(ok.status_code == 200, "feedback endpoint")
        short = space_app.create_app(holder, store, "short", queue=q, log=lambda m: None)
        check(short.routes[("POST", "/api/start")]("short").status_code == 401, "a code under 8 characters works")
    finally:
        sys.modules.pop("fastapi", None)
        sys.modules.pop("fastapi.responses", None)


# ------------------------------------------------------------------ feedback push with a fake hub client
def test_feedback_push(tmp):
    import space_app
    remote = tmp / "remote_dataset"
    made = []

    class CommitScheduler:
        def __init__(self, repo_id, repo_type, folder_path, path_in_repo, every, private, token, allow_patterns):
            self.kw = dict(repo_id=repo_id, repo_type=repo_type, folder_path=pathlib.Path(folder_path),
                           path_in_repo=path_in_repo, every=every, private=private, token=token,
                           allow_patterns=allow_patterns)
            self.lock = threading.Lock()
            made.append(self)

        def push_to_hub(self):    # what the real one does every `every` minutes, under the lock
            with self.lock:
                for p in self.kw["folder_path"].rglob("*"):
                    rel = p.relative_to(self.kw["folder_path"]).as_posix()
                    if p.is_file() and any(re.fullmatch(pat.replace("*", "[^/]*"), rel)
                                           for pat in self.kw["allow_patterns"]):
                        dst = remote / self.kw["path_in_repo"] / rel
                        dst.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copyfile(p, dst)

    hub = types.ModuleType("huggingface_hub")
    hub.CommitScheduler = CommitScheduler
    sys.modules["huggingface_hub"] = hub
    import os
    old = {k: os.environ.get(k) for k in ("FEEDBACK_REPO", "HF_TOKEN")}
    os.environ["FEEDBACK_REPO"], os.environ["HF_TOKEN"] = "someone/simart-tester-feedback", "fake-token-for-test"
    space_app.FEEDBACK_DIR = tmp / "fb3"
    try:
        store, sched = space_app.feedback_store(log=lambda m: None)
        k = sched.kw
        check(k["repo_type"] == "dataset" and k["private"] and k["path_in_repo"] == "feedback" and k["every"] <= 10,
              f"scheduler settings: {k}")
        check(store._lock is sched.lock, "the store writes under the scheduler's lock")
        svc = serve_core.Service(lambda m: ("SAXTA cavab.", "stop", 1.0), store, log=lambda m: None)
        st, a = svc.ask("parent", "Mənim e-poçtum ana@mail.az, necə?", [], "x")
        svc.rate(a["id"], "down", "zəng et 0501234567")
        (space_app.FEEDBACK_DIR / "junk.json.tmp").write_text("{}")
        sched.push_to_hub()
        pushed = sorted(p.relative_to(remote).as_posix() for p in remote.rglob("*") if p.is_file())
        check(len(pushed) == 2 and all(re.fullmatch(r"feedback/\d{4}-\d\d-\d\d/[0-9a-f]{32}(\.rating)?\.json", p)
                                       for p in pushed), f"pushed files: {pushed}")
        blob = " ".join((remote / p).read_text(encoding="utf-8") for p in pushed)
        check("ana@mail.az" not in blob and "0501234567" not in blob and "fake-token" not in blob, "masking / token")
        rows = export_feedback.main([str(remote), "--out", str(tmp / "hf.jsonl"), "--xlsx", str(tmp / "hf.xlsx")])
        check(len(rows) == 1 and rows[0]["rating"] == "down", "export reads the pushed dataset")
    finally:
        sys.modules.pop("huggingface_hub", None)
        for kk, v in old.items():
            if v is None:
                os.environ.pop(kk, None)
            else:
                os.environ[kk] = v


# ------------------------------------------------------------------ packaging
def test_packaging(tmp):
    import package_space
    out = tmp / "space"
    files, sha = package_space.write_tree(out)
    want = sorted(package_space.SPACE_FILES + package_space.TEMPLATES + [package_space.MARKER]
                  + [f"llm/knowledge/{p.name}" for p in (LLM / "knowledge").glob("*.md")]
                  + ["llm/knowledge/RETRIEVAL_SHA256"])
    check(files == want, f"unexpected Space files: {sorted(set(files) ^ set(want))}")
    check(not any(re.search(r"\.(zip|gguf|safetensors|xlsx)$|facts_run|drafts|splits|\.env|gold", f) for f in files),
          "archives, weights, data or run folders in the Space")
    (out / "llm" / "oops.txt").write_text("hf_" + "a" * 34)
    try:
        package_space.check_files(out, files + ["llm/oops.txt"])
        check(False, "a token in the package wasn't caught")
    except SystemExit:
        pass
    (out / "llm" / "oops.txt").unlink()
    try:
        package_space.write_tree(tmp)       # a folder it didn't make
        check(False, "it would have cleaned a foreign folder")
    except SystemExit:
        pass
    # the packaged tree, on its own (isolated Python, run from inside it), rebuilds all 118 test prompts
    probe = (
        "import json,sys\n"
        "sys.path.insert(0,'llm/serve/shared')\n"
        "import serve_core\n"
        "from simart_ft import retrieve\n"
        "assert str(retrieve.KNOWLEDGE_DIR).startswith(sys.argv[2]), retrieve.KNOWLEDGE_DIR\n"
        "from simart_ft.chat import eval_items\n"
        "from simart_ft.split import read_jsonl\n"
        "ix=retrieve.Index(); items=eval_items(read_jsonl(sys.argv[1])); ok=0\n"
        "for it in items:\n"
        "    c=it['context']; ok+=serve_core.build_messages(ix,it['audience'],c[-1]['content'],c[1:-1])[1]==c\n"
        "print(ok,len(items))\n")
    r = subprocess.run([sys.executable, "-I", "-B", "-c", probe, str(LLM / "data/splits/app_help_v4/test.jsonl"),
                        str(out.resolve())], cwd=out, capture_output=True, text=True)
    check(r.returncode == 0 and r.stdout.split() == ["118", "118"], f"packaged tree prompts: {r.stdout} {r.stderr[-300:]}")
    shutil.rmtree(out)


def test_notebook_and_files():
    nb = json.loads((LLM / "notebooks" / "hf_convert.ipynb").read_text(encoding="utf-8"))
    src = ""
    for c in nb["cells"]:
        if c["cell_type"] == "code":
            s = "".join(c["source"])
            ast.parse(s)
            src += s + "\n"
    check('UserSecretsClient().get_secret("HF_WRITE_TOKEN")' in src, "token from Kaggle Secrets")
    # the secret goes straight into HfApi and is never held in a variable that could be printed
    check(src.count("get_secret(") == 1 and 'HfApi(token=UserSecretsClient().get_secret("HF_WRITE_TOKEN"))' in src,
          "the token is read somewhere else too")
    check("repo_info(HF_MODEL_REPO" in src and ".private" in src, "refuses to upload to a public repo")
    pin = re.search(r'LLAMA_CPP_PYTHON = "([^"]+)"', src).group(1)
    req = (HF / "space_files_cpu" / "requirements.txt").read_text()
    check(f"llama-cpp-python=={pin}" in req, "llama-cpp-python pins differ (notebook vs Space)")
    check("serve_core.build_messages" in src and "llama_backend.LlamaBackend" in src, "notebook uses the Space's path")
    dock = (HF / "space_files_cpu" / "Dockerfile").read_text()
    readme = (HF / "space_files_cpu" / "README.md").read_text()
    check("llm/serve/hf_space/space_app.py" in dock and "app_port: 7860" in readme and "7860" in dock, "port / entry")
    check("sdk: docker" in readme, "Docker SDK")
    check(not re.search(r"hf_[A-Za-z0-9]{20,}|TOKEN=", dock), "secret in the Dockerfile")
    html = serve_core.PAGE_FILE.read_text(encoding="utf-8")
    for s in ('content="__BACKEND__"', "Növbədə: ", "təxminən 1 dəqiqə", "queue_full:", "not training data"):
        check(s in html, f"page: {s!r} missing")
    js = re.search(r"<script>(.*)</script>", html, re.S).group(1)
    node = shutil.which("node") or "/opt/homebrew/bin/node"
    if pathlib.Path(node).exists():
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False) as f:
            f.write(js)
        r = subprocess.run([node, "--check", f.name], capture_output=True, text=True)
        check(r.returncode == 0, f"page script: {r.stderr[:300]}")
    else:
        print("note: node not found, page script not syntax-checked")
    gi = (LLM / ".gitignore").read_text()
    check("serve/hf_space/_build/" in gi and "*.gguf" in gi, ".gitignore entries")


def main():
    with tempfile.TemporaryDirectory() as d:
        tmp = pathlib.Path(d)
        test_decoding()
        test_backend()
        test_queue_and_stream(tmp)
        test_endpoints(tmp)
        test_feedback_push(tmp)
        test_packaging(tmp)
        test_notebook_and_files()
    print("FAILED" if FAILS else "all Space checks passed", f"({len(FAILS)} failures)")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
