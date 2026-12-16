"""SİMART tester page on Modal: Qwen3-4B + the facts_run3 LoRA adapter, with the app's fact retrieval.

The user deploys this themselves (see README.md):

  modal deploy llm/serve/modal_demo/modal_app.py

Two parts:
  - Model (GPU, T4): loads the base model in fp16, applies the adapter and merges it, and answers one
    prompt at a time. min_containers=0, max_containers=1, a 2-minute scale-down window.
  - web (CPU): the page and the API. It checks the tester code and the rate limits, retrieves the facts,
    calls Model, applies the loop guard and writes the feedback log to the Volume. It never wakes the GPU
    for a page load, only for a question (and one warm-up when a tester enters the code).

All logic except running the model is in llm/serve/shared/serve_core.py (stdlib, shared with the Hugging Face
Space, tested on the Mac with fake models); demo_core.py here is a shim that imports it.
"""
import os
import pathlib
import sys

import modal

APP_NAME = "simart-demo"
VOLUME_NAME = "simart-demo"                 # holds /adapter/simart-lora-adapter.zip and /feedback/
SECRET_NAME = "simart-demo-access"          # holds TESTER_CODE
LIMITS_DICT = "simart-demo-limits"          # the daily answer counter
BASE_MODEL = "Qwen/Qwen3-4B"
BASE_DIR = "/models/qwen3-4b"
ADAPTER_ZIP = "/data/adapter/simart-lora-adapter.zip"
FEEDBACK_DIR = "/data/feedback"
GPU = "T4"
GPU_SCALEDOWN_S = 120
WEB_SCALEDOWN_S = 300

REMOTE_ROOT = "/root/simart"                # mirrors the repo, so demo_core's relative imports work
REMOTE_DEMO = f"{REMOTE_ROOT}/llm/serve/modal_demo"
REMOTE_SHARED = f"{REMOTE_ROOT}/llm/serve/shared"
HERE = pathlib.Path(__file__).resolve().parent
KNOWLEDGE_BUILD = HERE / "_build" / "knowledge"


def _core():
    """demo_core from the repo (local) or from the image copy (in a container)."""
    d = str(HERE) if (HERE / "demo_core.py").exists() else REMOTE_DEMO
    if d not in sys.path:
        sys.path.insert(0, d)
    import demo_core
    return demo_core


if modal.is_local():
    # the fact sheets as the Kaggle bundle had them; refuses to deploy if they no longer match the adapter
    _core().build_knowledge(KNOWLEDGE_BUILD)


def _add_code(image):
    llm = HERE.parent.parent
    ignore = ["**/__pycache__", "**/*.pyc"]
    return (image
            .add_local_dir(llm / "finetune" / "simart_ft", f"{REMOTE_ROOT}/llm/finetune/simart_ft", ignore=ignore)
            .add_local_file(llm / "scripts" / "validate_data.py", f"{REMOTE_ROOT}/llm/scripts/validate_data.py")
            .add_local_file(llm / "data" / "system_prompts.json", f"{REMOTE_ROOT}/llm/data/system_prompts.json")
            .add_local_dir(KNOWLEDGE_BUILD, f"{REMOTE_ROOT}/llm/knowledge")
            .add_local_file(HERE.parent / "shared" / "serve_core.py", f"{REMOTE_SHARED}/serve_core.py")
            .add_local_file(HERE.parent / "shared" / "page.html", f"{REMOTE_SHARED}/page.html")
            .add_local_file(HERE / "demo_core.py", f"{REMOTE_DEMO}/demo_core.py"))


def _download_base():
    from huggingface_hub import snapshot_download
    snapshot_download(BASE_MODEL, local_dir=BASE_DIR,
                      allow_patterns=["*.json", "*.safetensors", "*.txt", "*.model", "merges.txt", "vocab.json"])


# the training run's versions (facts_run3/run/summary.json)
gpu_image = _add_code(
    modal.Image.debian_slim(python_version="3.11")
    .pip_install("torch==2.6.0", "transformers==4.52.4", "peft==0.15.2", "bitsandbytes==0.46.0",
                 "accelerate==1.7.0", "safetensors", "huggingface_hub")
    .env({"HF_HUB_DISABLE_TELEMETRY": "1", "TOKENIZERS_PARALLELISM": "false"})
    .run_function(_download_base)
)
web_image = _add_code(modal.Image.debian_slim(python_version="3.11").pip_install("fastapi[standard]"))

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)


@app.cls(image=gpu_image, gpu=GPU, volumes={"/data": volume}, min_containers=0, max_containers=1,
         scaledown_window=GPU_SCALEDOWN_S, timeout=600)
class Model:
    # "fp16": base in fp16 with the adapter merged (the default, faster).
    # "4bit": base in 4-bit nf4 with the adapter unmerged, exactly as in the training run's test answers.
    quant: str = modal.parameter(default="fp16")

    @modal.enter()
    def load(self):
        import hashlib
        import time
        import zipfile

        import torch
        from peft import PeftModel
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

        t0 = time.time()
        if not os.path.exists(ADAPTER_ZIP):
            raise RuntimeError(f"adapter not found at {ADAPTER_ZIP}: upload it first (README step 3)")
        h = hashlib.sha256()
        with open(ADAPTER_ZIP, "rb") as f:
            for chunk in iter(lambda: f.read(1 << 20), b""):
                h.update(chunk)
        self.adapter_sha = h.hexdigest()
        with zipfile.ZipFile(ADAPTER_ZIP) as z:
            z.extractall("/tmp/adapter")
        adapter_dir = "/tmp/adapter/simart-lora-adapter"

        self.tok = AutoTokenizer.from_pretrained(BASE_DIR)
        if self.quant == "4bit":
            bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
                                     bnb_4bit_compute_dtype=torch.float16)
            base = AutoModelForCausalLM.from_pretrained(BASE_DIR, quantization_config=bnb, torch_dtype=torch.float16,
                                                        device_map={"": 0})
            self.model = PeftModel.from_pretrained(base, adapter_dir)
        elif self.quant == "fp16":   # the T4 has no bf16
            base = AutoModelForCausalLM.from_pretrained(BASE_DIR, torch_dtype=torch.float16, device_map={"": 0})
            self.model = PeftModel.from_pretrained(base, adapter_dir).merge_and_unload()
        else:
            raise ValueError(f"unknown quant {self.quant!r}")
        self.model.eval()
        self.end_ids = [i for i in {self.tok.convert_tokens_to_ids("<|im_end|>"), self.tok.eos_token_id}
                        if isinstance(i, int) and i >= 0]
        # fp16 trouble shows up as an empty answer: fail loudly at start, not on a tester's question
        text, _, _ = self._generate([{"role": "user", "content": "Salam"}], max_new_tokens=8)
        if not text.strip():
            raise RuntimeError("the model gives an empty answer in this precision")
        print(f"model ready ({self.quant}) in {time.time() - t0:.0f} s; adapter sha256 {self.adapter_sha[:16]}")

    def _generate(self, messages, max_new_tokens=None):
        import time

        import torch
        core = _core()
        from simart_ft.chat import render_prompt   # the training and eval prompt (thinking off)

        g = core.GENERATION
        prompt = render_prompt(self.tok, messages)
        enc = self.tok([prompt], return_tensors="pt", add_special_tokens=False).to(self.model.device)
        t = time.time()
        with torch.no_grad():
            out = self.model.generate(**enc, max_new_tokens=max_new_tokens or g["max_new_tokens"],
                                      do_sample=g["do_sample"], temperature=None, top_p=None, top_k=None,
                                      repetition_penalty=g["repetition_penalty"],
                                      no_repeat_ngram_size=g["no_repeat_ngram_size"],
                                      eos_token_id=self.end_ids, pad_token_id=self.tok.pad_token_id)
        ids = out[0, enc["input_ids"].shape[1]:].tolist()
        fin = "stop" if any(i in self.end_ids for i in ids) else "length"
        return self.tok.decode(ids, skip_special_tokens=True).strip(), fin, time.time() - t

    @modal.method()
    def generate(self, messages):
        """-> (text, finish_reason, seconds) for a conversation ending with a user turn."""
        return self._generate(messages)

    @modal.method()
    def warm(self):
        return {"quant": self.quant, "adapter_sha256": self.adapter_sha}


class DictDayCounter:
    """Answers per UTC day in a modal.Dict, so the cap survives the web container scaling down.
    The web function runs as one container, so a lock in demo_core.RateLimiter is enough."""

    def __init__(self, d):
        self.d = d

    def take(self, day, cap):
        n = self.d.get(day, 0)
        if n >= cap:
            return False
        self.d[day] = n + 1
        return True


@app.function(image=web_image, volumes={"/data": volume}, secrets=[modal.Secret.from_name(SECRET_NAME)],
              min_containers=0, max_containers=1, scaledown_window=WEB_SCALEDOWN_S, cpu=0.5, memory=1024,
              timeout=300)
@modal.concurrent(max_inputs=20)
@modal.asgi_app()
def web():
    import hmac

    from fastapi import Body, FastAPI, Header
    from fastapi.responses import HTMLResponse, JSONResponse

    core = _core()
    code = os.environ.get("TESTER_CODE", "")
    limiter = core.RateLimiter(per_session_per_min=int(os.environ.get("PER_SESSION_PER_MIN", 6)),
                               global_per_min=int(os.environ.get("GLOBAL_PER_MIN", 30)),
                               per_day=int(os.environ.get("ANSWERS_PER_DAY", 300)),
                               day_counter=DictDayCounter(modal.Dict.from_name(LIMITS_DICT, create_if_missing=True)))
    store = core.FeedbackStore(FEEDBACK_DIR, commit=volume.commit)
    service = core.Service(generate=None, store=store, limiter=limiter)
    page = core.PAGE_FILE.read_text(encoding="utf-8")
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    def allowed(given):
        return len(code) >= 8 and hmac.compare_digest((given or "").encode(), code.encode())

    def denied():
        return JSONResponse({"error": "bad_code"}, status_code=401)

    # plain (sync) handlers: FastAPI runs them in a thread pool, so the blocking Modal calls are fine
    @api.get("/", response_class=HTMLResponse)
    def index():
        return HTMLResponse(page, headers={"Cache-Control": "no-store", "X-Robots-Tag": "noindex"})

    @api.post("/api/start")
    def start(x_tester_code: str = Header(default="")):
        if not allowed(x_tester_code):
            return denied()
        Model().warm.spawn()     # wakes the GPU while the tester types the first question
        return {"ok": True}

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
            text, fin, secs = Model().generate.remote(ctx["messages"])
        except Exception as e:   # no question text in the log
            print(f"model call failed: {type(e).__name__}")
            return JSONResponse({"error": "model_error"}, status_code=502)
        return service.finish(ctx, text, fin, secs)

    @api.post("/api/feedback")
    def feedback(body: dict = Body(default={}), x_tester_code: str = Header(default="")):
        if not allowed(x_tester_code):
            return denied()
        status, out = service.rate(body.get("id"), body.get("rating"), body.get("comment", ""))
        return JSONResponse(out, status_code=status)

    return api


@app.local_entrypoint()
def compare(n: int = 20, quant: str = "fp16"):
    """Optional check after deploying (costs GPU time, about 5 s per question plus a cold start):
    answers the first n questions of app_help_v4's test set through the deployed model and compares them
    with the training run's own test answers (facts_run3/run/answers.jsonl, 4-bit).

      modal run llm/serve/modal_demo/modal_app.py::compare --n 20 [--quant 4bit]
    """
    import json

    core = _core()
    from simart_ft import evalcheck
    from simart_ft.chat import eval_items
    from simart_ft.split import read_jsonl

    llm = HERE.parent.parent
    items = sorted(eval_items(read_jsonl(llm / "data" / "splits" / core.FACTS_SPLIT / "test.jsonl")),
                   key=lambda x: x["id"])[: max(0, min(n, 118))]
    old = {r["id"]: r["text"] for r in read_jsonl(llm / "finetune" / "facts_run3" / "run" / "answers.jsonl")
           if r["model"] == "tuned_facts"}
    model = Model(quant=quant)
    out_path = HERE / "_build" / f"compare_{quant}.jsonl"
    same = passed = guarded = 0
    with open(out_path, "w", encoding="utf-8") as f:
        for it in items:
            text, fin, secs = model.generate.remote(it["context"])
            errs, _ = evalcheck.check_answer(it, text, it["context"][0]["content"], fin)
            _, reasons = core.guard(text, fin, it["audience"])
            same += text == old.get(it["id"])
            passed += not errs
            guarded += bool(reasons)
            f.write(json.dumps({"id": it["id"], "answer": text, "run3_answer": old.get(it["id"]),
                                "same": text == old.get(it["id"]), "errors": errs, "guard": reasons,
                                "seconds": round(secs, 2)}, ensure_ascii=False) + "\n")
    print(f"{len(items)} questions ({quant}): same text as the run3 test answer {same}, automatic checks "
          f"passed {passed}, loop guard {guarded}. Details: {out_path}")
