#!/usr/bin/env python3
"""Mac-only checks for the ZeroGPU Space: no torch, no GPU, no gradio, no accounts, no network.

  python3 -I -B llm/serve/hf_space/tests/test_zerogpu.py

Stand-ins for `spaces`, `gradio` (5.50's parameter names, taken from its source), `torch`, `transformers`,
`peft` and `huggingface_hub` carry the full request path:
  - hf_backend: the eval's exact generation settings, the prompt (Qwen3 template, thinking off, no special
    tokens added), streaming, the final text decoded from the ids, stop/length, errors re-raised;
    load(): nf4 = the audit's BitsAndBytesConfig, adapter unmerged; bf16 = full precision;
  - load_backend: only the adapter folder is downloaded, with the Space token, and its base model is checked;
  - gpu_function: @spaces.GPU(duration=...) wraps the generator;
  - ZeroGPU's startup simulated (cuda reported available, any real CUDA use outside @spaces.GPU raises): the
    nf4 and bf16 loads touch no real CUDA, the adapter is read into CPU memory, LoRA sits on its base layer's
    device, generation works only inside the GPU call, and the first live start's bug (peft reading the
    adapter onto "cuda") is reproduced when the CPU read is removed;
  - Tester: code check, rate limits, streaming chat, the guard's fallback, feedback records (masked, with the
    precision), a ZeroGPU quota error shown as the quota message with nothing stored, rating, compare;
  - build_ui: every UI text comes from page.html, the events and their inputs/outputs line up, the answer
    is queued with a concurrency limit, the compare endpoint is named and hidden, no unknown parameters;
  - compare_space.py against a fake Space (Gradio's REST call + SSE), and the packaging of the ZeroGPU target.
The shared core's own checks: llm/serve/modal_demo/tests/test_demo.py; the CPU option: test_space.py.
"""
import ast
import contextlib
import json
import os
import pathlib
import queue as _queue
import re
import shutil
import subprocess
import sys
import tempfile
import types

HF = pathlib.Path(__file__).resolve().parents[1]
SERVE = HF.parent
LLM = SERVE.parent
sys.path.insert(0, str(SERVE / "shared"))
sys.path.insert(0, str(HF))

import serve_core  # noqa: E402
from simart_ft.chat import eval_items, render_prompt  # noqa: E402
from simart_ft.fake import StubTokenizer  # noqa: E402
from simart_ft.split import read_jsonl  # noqa: E402

FAILS = []


def check(cond, msg):
    if not cond:
        FAILS.append(msg)
        print("FAIL:", msg)


@contextlib.contextmanager
def modules(**mods):
    old = {k: sys.modules.get(k) for k in mods}
    sys.modules.update(mods)
    try:
        yield
    finally:
        for k, v in old.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v


@contextlib.contextmanager
def env(**kv):
    old = {k: os.environ.get(k) for k in kv}
    for k, v in kv.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    try:
        yield
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


# ------------------------------------------------------------------ torch / transformers / peft stand-ins
class Ids:
    """A [1, n] tensor stand-in: enough for out[0, n:].tolist() and shape."""

    def __init__(self, ids):
        self.ids = list(ids)
        self.shape = (1, len(self.ids))

    def __getitem__(self, key):
        row, sl = key
        return Ids(self.ids[sl])

    def tolist(self):
        return list(self.ids)


class Enc(dict):
    def to(self, device):
        self["moved_to"] = device
        return self


class FakeTok(StubTokenizer):
    eos_token_id = 1
    END = 2           # <|im_end|>

    def __init__(self):
        self.calls = []

    def convert_tokens_to_ids(self, t):
        return self.END if t == "<|im_end|>" else -1

    def __call__(self, text, return_tensors=None, add_special_tokens=True):
        self.calls.append({"text": text, "add_special_tokens": add_special_tokens})
        return Enc(input_ids=Ids([ord(c) for c in text]))

    def decode(self, ids, skip_special_tokens=False):
        return "".join("" if (i in (1, 2) and skip_special_tokens) else chr(i) for i in ids)


def fake_torch():
    torch = types.ModuleType("torch")
    torch.no_grad = contextlib.nullcontext
    torch.float16, torch.bfloat16 = "float16", "bfloat16"
    return torch


class Streamer:
    def __init__(self, tok, skip_prompt=False, skip_special_tokens=False):
        self.kw = dict(skip_prompt=skip_prompt, skip_special_tokens=skip_special_tokens)
        self.q = _queue.Queue()

    def put_text(self, s):
        self.q.put(s)

    def end(self):
        self.q.put(None)

    def __iter__(self):
        while True:
            x = self.q.get(timeout=5)
            if x is None:
                return
            yield x


class FakeModel:
    def __init__(self, answer, end=True, fail=False):
        self.answer, self.end, self.fail = answer, end, fail
        self.device = "cuda"
        self.kwargs = None

    def generate(self, input_ids=None, streamer=None, moved_to=None, **kw):
        self.kwargs = kw
        if self.fail:
            raise RuntimeError("CUDA error (fake)")
        new = [ord(c) for c in self.answer] + ([FakeTok.END] if self.end else [])
        for c in self.answer:
            streamer.put_text(c)
        streamer.end()
        return Ids(input_ids.ids + new)


def fake_transformers(log):
    tr = types.ModuleType("transformers")
    tr.TextIteratorStreamer = Streamer

    class BitsAndBytesConfig:
        def __init__(self, **kw):
            self.kw = kw

    class Base:
        def __init__(self, kw):
            self.kw, self.moved = kw, None
            self.config = types.SimpleNamespace(use_cache=False)

        def to(self, device):
            self.moved = device
            return self

    class AutoModelForCausalLM:
        @staticmethod
        def from_pretrained(name, **kw):
            log.append(("base", name, kw))
            return Base(kw)

    class AutoTokenizer:
        @staticmethod
        def from_pretrained(name, **kw):
            log.append(("tok", name, kw))
            return FakeTok()

    tr.BitsAndBytesConfig, tr.AutoModelForCausalLM, tr.AutoTokenizer = BitsAndBytesConfig, AutoModelForCausalLM, AutoTokenizer
    peft = types.ModuleType("peft")

    class PeftModel:
        @staticmethod
        def from_pretrained(base, path, is_trainable=True, **kw):
            log.append(("peft", path, is_trainable))
            log.append(("peft_kw", kw))
            m = types.SimpleNamespace(base=base, config=base.config, evaluated=False, modules=lambda: [])
            m.eval = lambda: setattr(m, "evaluated", True)
            m.merge_and_unload = lambda: log.append(("merged",))
            return m

    peft.PeftModel = PeftModel
    return tr, peft


def test_hf_backend():
    import hf_backend
    msgs = [{"role": "system", "content": "SYS"}, {"role": "user", "content": "Sual?"}]
    with modules(torch=fake_torch(), transformers=fake_transformers([])[0]):
        tok = FakeTok()
        model = FakeModel("  Cavab budur.  ")
        be = hf_backend.HFBackend(model, tok, log=lambda m: None)
        events = list(be.stream(msgs))
        kinds = [k for k, _ in events]
        check(kinds[-2:] == ["stats", "end"] and set(kinds[:-2]) == {"token"}, f"event order {kinds[-3:]}")
        text, fin, secs = events[-1][1]
        check(text == "Cavab budur." and fin == "stop", f"final text/finish: {text!r} {fin}")
        check("".join(v for k, v in events if k == "token") == "  Cavab budur.  ", "streamed pieces")
        want = {"max_new_tokens": 400, "do_sample": False, "temperature": None, "top_p": None, "top_k": None,
                "repetition_penalty": 1.1, "no_repeat_ngram_size": 24, "eos_token_id": [1, 2] , "pad_token_id": 0}
        got = dict(model.kwargs)
        got["eos_token_id"] = sorted(got["eos_token_id"])
        check(got == want, f"generation settings differ from the eval: {got}")
        check(tok.calls[-1]["text"] == render_prompt(StubTokenizer(), msgs) and tok.calls[-1]["add_special_tokens"] is False,
              "prompt is not the eval's (template, thinking off, no special tokens)")
        check(tok.calls[-1]["text"].endswith("<|im_start|>assistant\n<think>\n\n</think>\n\n"), "thinking not off")
        st = events[-2][1]
        check(st["prompt_tokens"] == len(tok.calls[-1]["text"]) and st["answer_tokens"] == len("  Cavab budur.  ") + 1,
              f"stats {st}")
        long = hf_backend.HFBackend(FakeModel("yarım", end=False), tok, log=lambda m: None)
        check(long.generate(msgs)[1] == "length", "no end token -> length")
        bad = hf_backend.HFBackend(FakeModel("x", fail=True), tok, log=lambda m: None)
        try:
            list(bad.stream(msgs))
            check(False, "a generate error was swallowed")
        except RuntimeError:
            pass


def test_load():
    import hf_backend
    log = []
    tr, peft = fake_transformers(log)
    with modules(torch=fake_torch(), transformers=tr, peft=peft):
        m, tok = hf_backend.load("/x/adapter", "nf4", log=lambda s: None)
        base = [x for x in log if x[0] == "base"][-1]
        q = base[2]["quantization_config"].kw
        check(q == {"load_in_4bit": True, "bnb_4bit_quant_type": "nf4", "bnb_4bit_use_double_quant": True,
                    "bnb_4bit_compute_dtype": "float16"}, f"nf4 config differs from the audit: {q}")
        check(base[1] == "Qwen/Qwen3-4B" and base[2]["torch_dtype"] == "float16" and base[2]["device_map"] == {"": "cuda"},
              f"nf4 load: {base}")
        check(("peft", "/x/adapter", False) in log and ("merged",) not in log and m.evaluated, "adapter not unmerged/eval")
        check(("peft_kw", {"torch_device": "cpu"}) in log, "the adapter file is not read into CPU memory")
        log.clear()
        m, tok = hf_backend.load("/x/adapter", "bf16", revision="abc", log=lambda s: None)
        base = [x for x in log if x[0] == "base"][-1]
        check(base[2]["torch_dtype"] == "bfloat16" and "quantization_config" not in base[2] and m.base.moved == "cuda"
              and base[2]["revision"] == "abc", f"bf16 load: {base}")
        try:
            hf_backend.load("/x", "int8")
            check(False, "an unknown precision was accepted")
        except ValueError:
            pass


def test_load_backend(tmp):
    import zerogpu_app
    calls = []

    def snapshot_download(repo_id, repo_type=None, allow_patterns=None, token=None, local_dir=None):
        calls.append(dict(repo_id=repo_id, repo_type=repo_type, allow_patterns=allow_patterns, token=token))
        d = pathlib.Path(local_dir) / "adapter"
        d.mkdir(parents=True, exist_ok=True)
        (d / "adapter_config.json").write_text(json.dumps({"base_model_name_or_path": base_name}))
        return local_dir

    hub = types.ModuleType("huggingface_hub")
    hub.snapshot_download = snapshot_download
    log = []
    tr, peft = fake_transformers(log)
    zerogpu_app.MODEL_DIR = tmp / "model"
    base_name = "Qwen/Qwen3-4B"
    with modules(huggingface_hub=hub, torch=fake_torch(), transformers=tr, peft=peft), \
            env(MODEL_REPO="someone/simart-model", HF_TOKEN="fake-token-x", MODEL_PRECISION=None,
                SIMART_FAKE_MODEL=None, ADAPTER_PATH=None):
        be, prec = zerogpu_app.load_backend(log=lambda s: None)
        check(prec == "nf4" and calls[-1] == {"repo_id": "someone/simart-model", "repo_type": "model",
                                              "allow_patterns": ["adapter/*"], "token": "fake-token-x"},
              f"download: {calls[-1]} {prec}")
        check(("peft", str(tmp / "model" / "adapter"), False) in log, "adapter path")
        # bitsandbytes failing on the host: bf16, and the tag says so
        orig = tr.AutoModelForCausalLM.from_pretrained

        def no_bnb(name, **kw):
            if "quantization_config" in kw:
                raise RuntimeError("bitsandbytes: no GPU (fake)")
            return orig(name, **kw)
        tr.AutoModelForCausalLM.from_pretrained = staticmethod(no_bnb)
        be, prec = zerogpu_app.load_backend(log=lambda s: None)
        check(prec == "bf16, nf4 failed", f"nf4 fallback: {prec}")
        with env(NF4_FALLBACK="0"):
            try:
                zerogpu_app.load_backend(log=lambda s: None)
                check(False, "NF4_FALLBACK=0 still fell back")
            except RuntimeError:
                pass
        tr.AutoModelForCausalLM.from_pretrained = staticmethod(orig)
        base_name = "Qwen/Qwen3-8B"
        try:
            zerogpu_app.load_backend(log=lambda s: None)
            check(False, "an adapter for another base model was accepted")
        except SystemExit:
            pass


def test_gpu_function():
    import zerogpu_app
    seen = []
    spaces = types.ModuleType("spaces")

    def GPU(duration=None, size=None):
        def deco(fn):
            seen.append(duration)
            def wrapped(*a, **k):
                seen.append("on gpu")
                yield from fn(*a, **k)
            return wrapped
        return deco

    spaces.GPU = GPU
    with modules(spaces=spaces):
        f = zerogpu_app.gpu_function(zerogpu_app.FakeBackend(), 40)
        ev = list(f([{"role": "system", "content": "x" * 30}]))
    check(seen[:2] == [40, "on gpu"] and ev[-1][0] == "end", f"spaces.GPU not applied: {seen}")


# ------------------------------------------------------------------ ZeroGPU's startup, simulated
class ZeroGPUSim:
    """What ZeroGPU does to torch outside @spaces.GPU (spaces 0.53, zero/torch/patching.py):
    torch.cuda.is_available() says True and .to("cuda") succeeds, but the tensor stays in CPU memory as a
    "cuda" alias; anything that reaches the real GPU (safetensors' loader asked for device="cuda", a kernel,
    a bitsandbytes op that can't be emulated) raises "No CUDA GPUs are available". Inside the GPU call the
    aliases are on a real GPU. This is the class of bug the first live start hit."""
    ERROR = "No CUDA GPUs are available"

    def __init__(self, bnb_ok=True):
        self.on_gpu, self.bnb_ok, self.real_cuda_uses = False, bnb_ok, []

    def real_cuda(self, what):
        if not self.on_gpu:
            self.real_cuda_uses.append(what)
            raise RuntimeError(self.ERROR)

    def kernel(self, tensors, what):
        devices = {t.device for t in tensors}
        if len(devices) > 1:
            raise RuntimeError("Expected all tensors to be on the same device, but found at least two devices, "
                               "cuda:0 (ZeroGPU) and cpu!")
        if "cuda" in devices:
            self.real_cuda(what)


class SimTensor:
    def __init__(self, device="cpu"):
        self.device = device

    def to(self, device):          # an alias outside the GPU call: always allowed
        return SimTensor(str(device))

    def copy_(self, other):        # cross-device copy into an alias is allowed (it returns self)
        return self


class SimModule:
    def __init__(self, **children):
        self._params, self._children = [], dict(children)
        for k, v in children.items():
            setattr(self, k, v)

    def parameters(self):
        out = list(self._params)
        for c in self._children.values():
            for m in (c.values() if isinstance(c, dict) else [c]):
                out += m.parameters()
        return out

    def modules(self):
        out = [self]
        for c in self._children.values():
            for m in (c.values() if isinstance(c, dict) else [c]):
                out += m.modules()
        return out

    def to(self, device):
        self._params = [t.to(device) for t in self._params]
        for c in self._children.values():
            for m in (c.values() if isinstance(c, dict) else [c]):
                m.to(device)
        return self


class SimLinear(SimModule):
    def __init__(self, device="cpu"):
        super().__init__()
        self._params = [SimTensor(device)]

    @property
    def weight(self):
        return self._params[0]


def zerogpu_stack(sim, answer="Cavab."):
    """torch / transformers / peft / spaces stand-ins that behave like the real ones under ZeroGPU."""
    torch = fake_torch()
    torch.cuda = types.SimpleNamespace(is_available=lambda: True)      # patched by spaces
    tr = types.ModuleType("transformers")
    tr.TextIteratorStreamer = Streamer

    class BitsAndBytesConfig:
        def __init__(self, **kw):
            self.kw = kw

    class Base(SimModule):
        def __init__(self):
            super().__init__(layers={f"l{i}": SimLinear() for i in range(3)})
            self.config = types.SimpleNamespace(use_cache=False)

        @property
        def device(self):
            return self.parameters()[0].device

        def forward_params(self):
            return self.parameters()

    class AutoModelForCausalLM:
        @staticmethod
        def from_pretrained(name, quantization_config=None, device_map=None, **kw):
            base = Base()      # the checkpoint shards: read into CPU memory
            if quantization_config is not None:
                if not sim.bnb_ok:
                    sim.real_cuda("bitsandbytes quantization")
                base.to(device_map[""])     # quantized as each weight is placed on the (emulated) GPU
            return base

    class AutoTokenizer:
        @staticmethod
        def from_pretrained(name, **kw):
            return FakeTok()

    tr.BitsAndBytesConfig, tr.AutoModelForCausalLM, tr.AutoTokenizer = BitsAndBytesConfig, AutoModelForCausalLM, AutoTokenizer

    def safe_load_file(filename, device="cpu"):     # safetensors' Rust loader: no ZeroGPU interception
        if str(device).startswith("cuda"):
            sim.real_cuda("safetensors load_file(device='cuda')")
        return {"w": SimTensor(str(device))}

    class LoraLayer(SimModule):
        def __init__(self, base_layer):
            dev = base_layer.weight.device         # peft: _move_adapter_to_device_of_base_layer
            super().__init__(base_layer=base_layer, lora_A={"default": SimLinear(dev)},
                             lora_B={"default": SimLinear(dev)})

    peft = types.ModuleType("peft")

    class PeftModel(SimModule):
        def __init__(self, base):
            wrapped = {k: LoraLayer(v) for k, v in base.layers.items()}
            super().__init__(base_model=SimModule(layers=wrapped))
            self.base, self.config = base, base.config

        @property
        def device(self):
            return self.base.device

        def eval(self):
            return self

        @classmethod
        def from_pretrained(cls, model, model_id, adapter_name="default", is_trainable=False, **kwargs):
            # peft 0.15.2 load_adapter: torch_device=None -> infer_device() -> "cuda" if is_available()
            dev = kwargs.get("torch_device") or ("cuda" if torch.cuda.is_available() else "cpu")
            weights = safe_load_file(f"{model_id}/adapter_model.safetensors", device=dev)
            pm = cls(model)
            for m in pm.modules():
                for d in (getattr(m, "lora_A", None), getattr(m, "lora_B", None)):
                    if d:
                        d["default"].weight.copy_(weights["w"])
            return pm

        def generate(self, input_ids=None, streamer=None, **kw):
            sim.kernel(self.parameters(), "generate")
            new = [ord(c) for c in answer] + [FakeTok.END]
            for c in answer:
                streamer.put_text(c)
            streamer.end()
            return Ids(input_ids.ids + new)

    peft.PeftModel = PeftModel
    spaces = types.ModuleType("spaces")

    def GPU(duration=None, size=None):
        def deco(fn):
            def wrapped(*a, **k):
                sim.on_gpu = True
                try:
                    yield from fn(*a, **k)
                finally:
                    sim.on_gpu = False
            return wrapped
        return deco

    spaces.GPU = GPU
    return dict(torch=torch, transformers=tr, peft=peft, spaces=spaces)


def test_zerogpu_startup(tmp):
    """Startup under ZeroGPU's rules: cuda is "available", but any real CUDA use outside @spaces.GPU raises."""
    import hf_backend
    import zerogpu_app
    msgs = [{"role": "system", "content": "SYS"}, {"role": "user", "content": "Sual?"}]

    # 1. the audited nf4 load: no real CUDA, the adapter read into CPU memory, LoRA on the base's device
    sim = ZeroGPUSim()
    with modules(**zerogpu_stack(sim)):
        try:
            model, tok = hf_backend.load("/x/adapter", "nf4", log=lambda s: None)
        except RuntimeError as e:
            model = None
            check(False, f"nf4 load touched real CUDA at startup: {e}")
        check(sim.real_cuda_uses == [], f"real CUDA used at startup: {sim.real_cuda_uses}")
        if model is not None:
            devs = {p.device for p in model.parameters()}
            check(devs == {"cuda"}, f"base and LoRA not all on the (emulated) GPU: {devs}")
            be = hf_backend.HFBackend(model, tok, log=lambda s: None)
            # 2. generating outside the GPU call fails, as on ZeroGPU; inside it works and streams
            try:
                list(be.stream(msgs))
                check(False, "the simulation let a kernel run outside @spaces.GPU")
            except RuntimeError as e:
                check(ZeroGPUSim.ERROR in str(e), f"unexpected error outside the GPU call: {e}")
            ev = list(zerogpu_app.gpu_function(be, 40)(msgs))
            check(ev[-1] == ("end", ("Cavab.", "stop", ev[-1][1][2])), f"generation in the GPU call: {ev[-1]}")
            # 3. a LoRA layer left on the CPU is put back next to its base layer
            lora = [m for m in model.modules() if hasattr(m, "lora_A")][0].lora_A["default"]
            lora.to("cpu")
            try:
                list(zerogpu_app.gpu_function(be, 40)(msgs))
                check(False, "the simulation missed a LoRA layer on the CPU")
            except RuntimeError as e:
                check("same device" in str(e), f"unexpected mixed-device error: {e}")
            check(hf_backend._adapter_on_base_device(model) == 1, "the misplaced LoRA layer was not moved")
            check(list(zerogpu_app.gpu_function(be, 40)(msgs))[-1][0] == "end", "generation after moving it back")

    # 4. the first live start's bug, reproduced: peft left to pick the device reads the adapter onto "cuda"
    sim = ZeroGPUSim()
    with modules(**zerogpu_stack(sim)):
        saved, hf_backend.ADAPTER_LOAD_DEVICE = hf_backend.ADAPTER_LOAD_DEVICE, None
        try:
            hf_backend.load("/x/adapter", "bf16", log=lambda s: None)
            check(False, "the simulation did not catch peft loading the adapter onto CUDA")
        except RuntimeError as e:
            check(ZeroGPUSim.ERROR in str(e), f"unexpected error: {e}")
        finally:
            hf_backend.ADAPTER_LOAD_DEVICE = saved
        check(sim.real_cuda_uses == ["safetensors load_file(device='cuda')"], f"{sim.real_cuda_uses}")

    # 5. bitsandbytes refusing at startup: bf16 loads cleanly, the tag and the log say where nf4 failed
    def snapshot_download(repo_id, repo_type=None, allow_patterns=None, token=None, local_dir=None):
        d = pathlib.Path(local_dir) / "adapter"
        d.mkdir(parents=True, exist_ok=True)
        (d / "adapter_config.json").write_text(json.dumps({"base_model_name_or_path": "Qwen/Qwen3-4B"}))
        return local_dir

    hub = types.ModuleType("huggingface_hub")
    hub.snapshot_download = snapshot_download
    zerogpu_app.MODEL_DIR = tmp / "model_sim"
    for bnb_ok, want in ((True, "nf4"), (False, "bf16, nf4 failed")):
        sim, lines = ZeroGPUSim(bnb_ok=bnb_ok), []
        with modules(huggingface_hub=hub, **zerogpu_stack(sim)), \
                env(MODEL_REPO="someone/m", HF_TOKEN="fake-token-x", MODEL_PRECISION=None, SIMART_FAKE_MODEL=None,
                    ADAPTER_PATH=None, NF4_FALLBACK=None):
            try:
                be, prec = zerogpu_app.load_backend(log=lines.append)
            except Exception as e:   # noqa: BLE001
                check(False, f"load_backend failed under ZeroGPU (bnb_ok={bnb_ok}): {e!r}")
                continue
            check(prec == want, f"precision tag {prec!r}, wanted {want!r}")
            if not bnb_ok:
                fail = [x for x in lines if "4-bit load failed" in x]
                check(fail and " at " in fail[0] and "test_zerogpu.py" in fail[0],
                      f"the fallback log doesn't say where nf4 failed: {fail}")
            ev = list(zerogpu_app.gpu_function(be, 40)(msgs))
            check(ev[-1][0] == "end", f"no answer after startup (bnb_ok={bnb_ok})")


# ------------------------------------------------------------------ the request path
def make_tester(tmp, backend=None, gpu=None, limiter=None, admin_code="admin-kod-1"):
    import zerogpu_app
    store = serve_core.FeedbackStore(tmp)
    be = backend or zerogpu_app.FakeBackend()
    t = zerogpu_app.Tester(gpu or (lambda m: be.stream(m)), store, "kod-12345", admin_code, limiter=limiter,
                           adapter_tag=serve_core.ADAPTER_TAG + " [nf4]", log=lambda m: None)
    return t, store


def test_tester(tmp):
    import zerogpu_app
    UI = zerogpu_app.UI
    t, store = make_tester(tmp / "a")
    check(t.login("yanlış")[0] is False and t.login("kod-12345")[0] is True, "login")
    short, _ = make_tester(tmp / "s")
    short.code = "short"
    check(short.login("short")[0] is False, "a code under 8 characters was accepted")
    out = list(t.answer("Sual?", "parent", [], None, False, "s1"))
    check(len(out) == 1 and out[0][3] == UI["badCode"], "not logged in")
    out = list(t.answer("Mənim nömrəm 0501234567, sinifdən necə çıxım?", "parent", [], None, True, "s1"))
    chat, hist, lid, status = out[-1]
    check(out[0][3] == UI["wait"] and any(o[3] == UI["writing"] for o in out), "status while streaming")
    check(len(out) > 3 and out[2][0][-1]["content"] != out[-2][0][-1]["content"], "tokens didn't stream")
    check(hist == chat and hist[-1]["role"] == "assistant" and hist[-1]["content"] == zerogpu_app.FakeBackend().answer
          and status == UI["rated_last"] and re.fullmatch(r"[0-9a-f]{32}", lid), f"final state {status} {lid}")
    rec = json.loads(next(pathlib.Path(tmp / "a").glob(f"*/{lid}.json")).read_text())
    check(rec["adapter"].endswith("[nf4]") and "0501234567" not in rec["question"] and not rec["guard_fired"],
          f"record {rec['adapter']} {rec['question']}")
    check(tuple(rec) == serve_core.EXCHANGE_FIELDS, "record fields changed")
    # a follow-up keeps history; the guard replaces a looping answer
    loop = zerogpu_app.FakeBackend(answer=" ".join(["Tənzimləmələr səhifəsinə keçin və kodu yazın."] * 12))
    t2, _ = make_tester(tmp / "b", backend=loop)
    out = list(t2.answer("Yenə?", "child_9_11", hist, lid, True, "s2"))
    h2 = out[-1][1]
    check(h2[-1]["content"] == serve_core.FALLBACK["child"] and len(h2) == len(hist) + 2, "guard fallback not shown")
    # rating with a masked comment
    check(t.rate("down", "zəng: 0501234567", lid, True) == UI["thanks"], "rating")
    r = json.loads(next(pathlib.Path(tmp / "a").glob(f"*/{lid}.rating.json")).read_text())
    check(r["rating"] == "down" and "0501234567" not in r["comment"], "rating record")
    check(t.rate("up", "", None, True) == UI["error"] and t.rate("up", "", lid, False) == UI["error"], "rate guards")
    # ZeroGPU quota error: the quota message, nothing stored; any other error: the error message
    class ZeroGPUQuotaExceeded(Exception):
        pass

    def quota(m):
        raise ZeroGPUQuotaExceeded("You have exceeded your free ZeroGPU quota (40s requested vs. 12s left)")
        yield

    def broken(m):
        yield ("token", "ya")
        raise RuntimeError("boom")

    for fn, want in ((quota, UI["gpu_quota"]), (broken, UI["error"])):
        tq, _ = make_tester(tmp / f"q{want[:3]}", gpu=fn)
        before = len(list((tmp).rglob("*.json")))
        out = list(tq.answer("Sual?", "parent", hist, lid, True, "s3"))
        check(out[-1][3] == want and out[-1][1] == hist and out[-1][2] == lid, f"error path for {fn.__name__}")
        check(len(list((tmp).rglob("*.json"))) == before, "a failed answer was stored")
    # rate limit (6 per session per minute) and bad questions
    t3, _ = make_tester(tmp / "c", limiter=serve_core.RateLimiter(per_session_per_min=1))
    list(t3.answer("Bir", "parent", [], None, True, "s4"))
    check(list(t3.answer("İki", "parent", [], None, True, "s4"))[-1][3] == UI["rate_session"], "rate limit")
    check(list(t3.answer("", "parent", [], None, True, "s5"))[-1][3] == UI["bad_question"], "empty question")
    check(list(t3.answer("x", "nobody", [], None, True, "s5"))[-1][3] == UI["error"], "bad audience")
    # compare: admin code, the same path, nothing stored
    n = len(list((tmp / "a").rglob("*.json")))
    check(json.loads(t.compare("kod-12345", "{}"))["error"] == "bad_code", "compare takes the tester code")
    res = json.loads(t.compare("admin-kod-1", json.dumps({"audience": "parent", "question": "Sinifdən necə çıxım?"})))
    check(res["answer"] == zerogpu_app.FakeBackend().answer and res["finish_reason"] == "stop" and res["guard"] == []
          and res["adapter"].endswith("[nf4]") and res["sections"] and "prompt_tokens" in res, f"compare result {res}")
    check(len(list((tmp / "a").rglob("*.json"))) == n, "compare stored something")
    off, _ = make_tester(tmp / "d", admin_code="")
    check(json.loads(off.compare("", "{}"))["error"] == "bad_code", "compare without ADMIN_CODE must be off")
    check(json.loads(t.compare("admin-kod-1", "not json"))["error"] == "bad_request", "compare bad payload")


# ------------------------------------------------------------------ gradio stand-in (5.50 parameter names)
GR_PARAMS = {   # from gradio 5.50.0's source (ast over __init__ / queue / launch / event listener signatures)
    "Blocks": {"analytics_enabled", "css", "css_paths", "delete_cache", "fill_height", "fill_width", "head",
               "head_paths", "js", "mode", "theme", "title"},
    "Markdown": {"value", "label", "every", "inputs", "show_label", "rtl", "latex_delimiters", "visible", "elem_id",
                 "elem_classes", "render", "key", "preserved_by_key", "sanitize_html", "line_breaks",
                 "header_links", "height", "max_height", "min_height", "show_copy_button", "container", "padding"},
    "State": {"value", "render", "time_to_live", "delete_callback"},
    "Column": {"scale", "min_width", "variant", "visible", "elem_id", "elem_classes", "render", "show_progress",
               "key", "preserved_by_key"},
    "Row": {"variant", "visible", "elem_id", "elem_classes", "render", "height", "max_height", "min_height",
            "equal_height", "show_progress", "scale", "key", "preserved_by_key"},
    "Textbox": {"value", "type", "lines", "max_lines", "placeholder", "label", "info", "every", "inputs",
                "show_label", "container", "scale", "min_width", "interactive", "visible", "elem_id", "autofocus",
                "autoscroll", "elem_classes", "render", "key", "preserved_by_key", "text_align", "rtl",
                "show_copy_button", "max_length", "submit_btn", "stop_btn", "html_attributes"},
    "Button": {"value", "every", "inputs", "variant", "size", "icon", "link", "visible", "interactive", "elem_id",
               "elem_classes", "render", "key", "preserved_by_key", "scale", "min_width"},
    "Dropdown": {"choices", "value", "type", "multiselect", "allow_custom_value", "max_choices", "filterable",
                 "label", "info", "every", "inputs", "show_label", "container", "scale", "min_width",
                 "interactive", "visible", "elem_id", "elem_classes", "render", "key", "preserved_by_key"},
    "Chatbot": {"value", "type", "label", "every", "inputs", "show_label", "container", "scale", "min_width",
                "visible", "elem_id", "elem_classes", "autoscroll", "render", "key", "preserved_by_key", "height",
                "resizable", "resizeable", "max_height", "min_height", "editable", "latex_delimiters", "rtl",
                "show_share_button", "show_copy_button", "watermark", "avatar_images", "sanitize_html",
                "render_markdown", "feedback_options", "feedback_value", "bubble_full_width", "line_breaks",
                "layout", "placeholder", "examples", "show_copy_all_button", "allow_file_downloads",
                "group_consecutive_messages", "allow_tags"},
    "event": {"fn", "inputs", "outputs", "api_name", "api_description", "scroll_to_output", "show_progress",
              "show_progress_on", "queue", "batch", "max_batch_size", "preprocess", "postprocess", "cancels",
              "trigger_mode", "js", "concurrency_limit", "concurrency_id", "show_api", "time_limit",
              "stream_every", "like_user_message", "key", "validator"},
    "queue": {"status_update_rate", "api_open", "max_size", "default_concurrency_limit"},
    "launch": {"show_error", "show_api", "ssr_mode", "server_name", "server_port"},
}
POSITIONAL = {"Markdown": ["value"], "Textbox": ["value"], "Button": ["value"], "State": ["value"],
              "Chatbot": ["value"], "Dropdown": ["choices", "value"], "Blocks": []}


def fake_gradio():
    gr = types.ModuleType("gradio")
    gr.made, gr.events, gr.queued, gr.launched = [], [], [], []

    class Comp:
        kind = None

        def __init__(self, *args, **kw):
            names = POSITIONAL.get(self.kind, [])
            check(len(args) <= len(names), f"{self.kind}: too many positional args")
            kw.update(dict(zip(names, args)))
            bad = set(kw) - GR_PARAMS[self.kind]
            check(not bad, f"{self.kind}: parameters gradio 5.50 doesn't have: {bad}")
            self.kw = kw
            gr.made.append(self)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def _listener(name):
            def listen(self, fn, inputs=None, outputs=None, **kw):
                bad = set(kw) - GR_PARAMS["event"]
                check(not bad, f"event: parameters gradio 5.50 doesn't have: {bad}")
                gr.events.append({"src": self, "name": name, "fn": fn, "inputs": inputs or [],
                                  "outputs": outputs or [], "kw": kw})
            return listen

        click, submit, change = _listener("click"), _listener("submit"), _listener("change")

    for name in ("Markdown", "State", "Column", "Row", "Textbox", "Button", "Dropdown", "Chatbot"):
        setattr(gr, name, type(name, (Comp,), {"kind": name}))

    class Blocks(Comp):
        kind = "Blocks"

        def queue(self, **kw):
            check(not set(kw) - GR_PARAMS["queue"], f"queue: {kw}")
            gr.queued.append(kw)
            return self

        def launch(self, **kw):
            check(not set(kw) - GR_PARAMS["launch"], f"launch: {kw}")
            gr.launched.append(kw)

    gr.Blocks = Blocks
    gr.Request = type("Request", (), {})
    gr.update = lambda **kw: dict(kw, __type__="update")
    return gr


def test_ui(tmp):
    import zerogpu_app
    UI = zerogpu_app.UI
    gr = fake_gradio()
    t, _ = make_tester(tmp / "ui")
    demo = zerogpu_app.build_ui(gr, t)
    page_values = set(UI.values())
    texts = []
    for c in gr.made:
        for k in ("value", "label", "placeholder", "title"):
            v = c.kw.get(k) if not (c.kind == "Dropdown" and k == "value") else None
            if isinstance(v, str) and v:
                texts.append(v)
        for lab, _ in c.kw.get("choices") or []:
            texts.append(lab)
    loose = [s for s in texts if s not in page_values and not s.startswith("## ") and s not in ("👍", "👎")]
    check(not loose, f"UI text that isn't from page.html: {loose}")
    check(f"## {UI['title']}" in texts and UI["note"] in texts and UI["speed_gpu"] in texts, "title/note/speed note")
    chats = [c for c in gr.made if c.kind == "Chatbot"]
    check(chats and chats[0].kw.get("type") == "messages", "Chatbot must use type='messages' on gradio 5")
    dd = [c for c in gr.made if c.kind == "Dropdown"][0]
    check([v for _, v in dd.kw["choices"]] == list(serve_core.AUDIENCES), "audience switch")
    for ev in gr.events:
        fn = ev["fn"]
        n_in = len(ev["inputs"])
        code = getattr(fn, "__code__", None)
        if code is not None:
            params = [p for p in code.co_varnames[:code.co_argcount] if p not in ("self", "request")]
            check(len(params) == n_in, f"{fn.__name__}: {len(params)} parameters for {n_in} inputs")
    answers = [e for e in gr.events if getattr(e["fn"], "__name__", "") == "do_answer"]
    check(len(answers) == 2 and all(e["kw"].get("concurrency_limit") == 2 and e["kw"].get("show_api") is False
                                    for e in answers), "answer events (send + Enter) queued with a limit, hidden")
    comp = [e for e in gr.events if e["kw"].get("api_name") == "compare"]
    check(len(comp) == 1 and comp[0]["kw"]["show_api"] is False, "compare endpoint")
    check(all(e["kw"].get("show_api") is False for e in gr.events), "an event shows in the API page")
    check(gr.queued and gr.queued[-1]["max_size"] == 16, "queue size")
    # drive the UI functions the way gradio would
    login = [e for e in gr.events if e["name"] == "click" and getattr(e["fn"], "__name__", "") == "do_login"][0]
    ok = login["fn"]("kod-12345")
    check(ok[0] is True and ok[1]["visible"] is False and ok[2]["visible"] is True and len(ok) == len(login["outputs"]),
          "login shows the chat")
    req = gr.Request()
    req.session_hash = "abc"
    steps = list(answers[0]["fn"]("Sinifdən necə çıxım?", "parent", [], None, True, req))
    check(all(len(s) == len(answers[0]["outputs"]) for s in steps), "answer outputs don't line up")
    final = steps[-1]
    check(final[0][-1]["role"] == "assistant" and final[4] == "" and final[6] is None, "answer final step")
    up = [e for e in gr.events if e["src"].kw.get("value") == "👍"][0]
    kind, msg = up["fn"]("yaxşı", final[2], True)
    check(kind == "up" and msg == UI["thanks"], "👍 rates the latest answer")
    reset = [e for e in gr.events if getattr(e["fn"], "__name__", "") == "do_reset"]
    check(len(reset) == 2 and reset[0]["fn"]()[:3] == ([], [], None), "Yeni söhbət / audience change reset")
    check(demo is not None, "no Blocks")


# ------------------------------------------------------------------ compare_space.py against a fake Space
def test_compare_script(tmp):
    import compare_space
    import zerogpu_app
    t, _ = make_tester(tmp / "cmp")
    sent = []

    class Resp:
        def __init__(self, body):
            self.body = body

        def read(self):
            return self.body

        def __iter__(self):
            return iter(self.body.splitlines(keepends=True))

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    pending = {}

    def opener(req, timeout=None):
        hdr = {k.lower(): v for k, v in req.header_items()}
        sent.append((req.get_method(), req.full_url, hdr))
        if req.get_method() == "POST":
            data = json.loads(req.data)["data"]
            pending["x"] = t.compare(*data)
            return Resp(b'{"event_id": "e1"}')
        out = json.dumps([pending["x"]])
        return Resp(f"event: generating\ndata: null\n\nevent: complete\ndata: {out}\n\n".encode())

    summary, rows = compare_space.compare("https://someone-simart-tester.hf.space", "tok-fake", "admin-kod-1", 4,
                                          tmp / "out", opener=opener, log=lambda m: None)
    check(summary["answered"] == 4 and summary["errors"] == 0 and summary["adapter"].endswith("[nf4]"),
          f"compare summary {summary}")
    check(sent[0][1] == "https://someone-simart-tester.hf.space/gradio_api/call/compare"
          and sent[1][1].endswith("/gradio_api/call/compare/e1"), f"REST paths {sent[:2]}")
    check(sent[0][2].get("x-hf-authorization") == "Bearer tok-fake" and "authorization" not in sent[0][2],
          "token header (as gradio_client sends it)")
    out = (tmp / "out" / "compare.jsonl").read_text() + (tmp / "out" / "summary.json").read_text()
    check("tok-fake" not in out and "admin-kod-1" not in out, "token or admin code written to the results")
    items = sorted(eval_items(read_jsonl(compare_space.TEST)), key=lambda x: x["id"])
    check([r["id"] for r in rows] == [x["id"] for x in items[::len(items) // 4][:4]], "question spread")
    check(compare_space.space_url("bglyv/simart-tester") == "https://bglyv-simart-tester.hf.space", "space URL")
    s2, rows2 = compare_space.compare("https://x.hf.space", None, "wrong-code-1", 3, tmp / "out2", opener=opener,
                                      log=lambda m: None)
    check(len(rows2) == 1 and rows2[0]["error"] == "bad_code", "a bad admin code stops the run")
    check(compare_space.MAX_N == 40 and len(compare_space.pick_items(min(1000, compare_space.MAX_N))) <= 40, "cap")


# ------------------------------------------------------------------ packaging (ZeroGPU target)
def test_packaging(tmp):
    import package_space
    out = tmp / "space"
    files, sha = package_space.write_tree(out, target="zerogpu")
    t = package_space.TARGETS["zerogpu"]
    want = sorted(package_space.space_files("zerogpu") + t["templates"] + [package_space.MARKER]
                  + [f"llm/knowledge/{p.name}" for p in (LLM / "knowledge").glob("*.md")]
                  + ["llm/knowledge/RETRIEVAL_SHA256"])
    check(files == want, f"unexpected ZeroGPU Space files: {sorted(set(files) ^ set(want))}")
    check(not any(re.search(r"\.(zip|gguf|safetensors|bin|pt|xlsx)$|facts_run|drafts|splits|\.env|gold|adapter|"
                            r"llama|Dockerfile|(^|/)_(build|compare|feedback)/", f) for f in files),
          f"weights, data, run folders or CPU-only files in the ZeroGPU Space: "
          f"{[f for f in files if re.search(r'adapter|llama|Dockerfile|/_(build|compare|feedback)/|splits|drafts', f)]}")
    readme = (out / "README.md").read_text(encoding="utf-8")
    req = (out / "requirements.txt").read_text(encoding="utf-8")
    check("sdk: gradio" in readme and "sdk_version: 5.50.0" in readme
          and "app_file: llm/serve/hf_space/zerogpu_app.py" in readme and "ZeroGPU" in readme, "Space card")
    for pin in ("transformers==4.52.4", "peft==0.15.2", "accelerate==1.7.0", "torch==2.9.1", "bitsandbytes==0.48.2"):
        check(pin in req, f"requirements: {pin}")
    check("gradio" not in re.sub(r"#.*", "", req), "gradio must come from sdk_version, not requirements")
    # the packaged ZeroGPU app imports on its own (isolated Python, fake model) and rebuilds the 118 prompts
    probe = (
        "import json,sys,os\n"
        "sys.path.insert(0,'llm/serve/hf_space')\n"
        "import zerogpu_app, serve_core\n"
        "from simart_ft import retrieve\n"
        "assert str(retrieve.KNOWLEDGE_DIR).startswith(sys.argv[2])\n"
        "from simart_ft.chat import eval_items\n"
        "from simart_ft.split import read_jsonl\n"
        "ix=retrieve.Index(); items=eval_items(read_jsonl(sys.argv[1])); ok=0\n"
        "for it in items:\n"
        "    c=it['context']; ok+=serve_core.build_messages(ix,it['audience'],c[-1]['content'],c[1:-1])[1]==c\n"
        "print(ok,len(items),len(zerogpu_app.UI))\n")
    r = subprocess.run([sys.executable, "-I", "-B", "-c", probe, str(LLM / "data/splits/app_help_v4/test.jsonl"),
                        str(out.resolve())], cwd=out, capture_output=True, text=True)
    check(r.returncode == 0 and r.stdout.split()[:2] == ["118", "118"], f"packaged ZeroGPU tree: {r.stdout} {r.stderr[-300:]}")
    shutil.rmtree(out)
    gi = (LLM / ".gitignore").read_text()
    check("serve/hf_space/_compare/" in gi, ".gitignore: _compare")
    for f in ("zerogpu_app.py", "compare_space.py", "hf_feedback.py"):
        src = (HF / f).read_text(encoding="utf-8")
        ast.parse(src)
        check(not re.search(r"hf_[A-Za-z0-9]{20,}", src), f"{f}: looks like a token")
        leaks = [n.id for c in ast.walk(ast.parse(src)) if isinstance(c, ast.Call) and getattr(c.func, "id", "") in
                 ("print", "log") for a in c.args for n in ast.walk(a) if isinstance(n, ast.Name)
                 and n.id in ("token", "code", "admin", "admin_code", "tok")]
        check(not leaks, f"{f}: prints a token or code ({leaks})")


def main():
    with tempfile.TemporaryDirectory() as d:
        tmp = pathlib.Path(d)
        test_hf_backend()
        test_load()
        test_load_backend(tmp)
        test_gpu_function()
        test_zerogpu_startup(tmp)
        test_tester(tmp)
        test_ui(tmp)
        test_compare_script(tmp)
        test_packaging(tmp)
    print("FAILED" if FAILS else "all ZeroGPU checks passed", f"({len(FAILS)} failures)")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
