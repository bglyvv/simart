"""The facts_run3 model with transformers + peft, generating exactly like the audited eval.

Used by the ZeroGPU Space (llm/serve/hf_space/zerogpu_app.py). Mirrors llm/finetune/train_job.py's RAG eval:

  - base Qwen/Qwen3-4B, the LoRA adapter loaded unmerged with peft.PeftModel (as in the audit);
  - precision "nf4" = the audited load: 4-bit nf4, double quantization, fp16 compute, fp16 weights elsewhere;
    "bf16" / "fp16" = the full base model in that dtype (the fallback if bitsandbytes fails on the GPU host);
  - the prompt from simart_ft.chat.render_prompt (Qwen3's chat template, thinking off), no special tokens added;
  - greedy, repetition_penalty 1.1, no_repeat_ngram_size 24, max_new_tokens 400 (serve_core.GENERATION),
    temperature/top_p/top_k cleared so Qwen3's own sampling defaults can't apply, stop at <|im_end|> or eos;
  - the answer is decoded from the new token ids with skip_special_tokens and stripped, and finish_reason is
    "stop" if an end token was produced, else "length" (as the eval did).

The streamed pieces (TextIteratorStreamer) are only for display; the final text is decoded from the ids, so it
is the same string the eval would have produced for the same tokens.

torch, transformers and peft are imported inside the functions, so the Mac tests run with stand-ins.
"""
import pathlib
import sys
import threading
import time

SHARED_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(SHARED_DIR))

import serve_core  # noqa: E402
from simart_ft.chat import render_prompt  # noqa: E402

BASE_MODEL = "Qwen/Qwen3-4B"
PRECISIONS = ("nf4", "bf16", "fp16")


ADAPTER_LOAD_DEVICE = "cpu"


def load(adapter_dir, precision="nf4", base_model=BASE_MODEL, revision=None, device="cuda", log=print):
    """-> (model, tokenizer). Runs at startup on ZeroGPU, outside @spaces.GPU, where there is no real GPU:

      - the base model is placed with .to("cuda") / device_map={"": "cuda"}; the `spaces` package intercepts
        these and keeps the weights in CPU memory until a @spaces.GPU call (the documented pattern);
      - the adapter file is read into CPU memory (torch_device="cpu"). Left to itself, peft sees
        torch.cuda.is_available() (patched to True) and asks safetensors to load straight onto CUDA, which
        bypasses the interception and fails with "No CUDA GPUs are available" (the first live start);
      - peft creates the LoRA layers on their base layer's device and copies the CPU weights in;
        _adapter_on_base_device() then checks that every LoRA layer sits where its base layer is.

    Nothing here runs a real CUDA operation."""
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    if precision not in PRECISIONS:
        raise ValueError(f"precision must be one of {PRECISIONS}")
    tok = AutoTokenizer.from_pretrained(base_model, revision=revision)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    if precision == "nf4":
        from transformers import BitsAndBytesConfig
        bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
                                 bnb_4bit_compute_dtype=torch.float16)
        base = AutoModelForCausalLM.from_pretrained(base_model, revision=revision, quantization_config=bnb,
                                                    torch_dtype=torch.float16, device_map={"": device},
                                                    attn_implementation="sdpa")
    else:
        dtype = torch.bfloat16 if precision == "bf16" else torch.float16
        base = AutoModelForCausalLM.from_pretrained(base_model, revision=revision, torch_dtype=dtype,
                                                    attn_implementation="sdpa")
        base.to(device)
    model = PeftModel.from_pretrained(base, str(adapter_dir), is_trainable=False, torch_device=ADAPTER_LOAD_DEVICE)
    moved = _adapter_on_base_device(model)
    if moved:
        log(f"moved {moved} LoRA layers to their base layer's device")
    model.eval()
    model.config.use_cache = True
    log(f"model loaded: {base_model} + adapter ({precision}, adapter unmerged)")
    return model, tok


def _adapter_on_base_device(model):
    """Puts each LoRA layer (lora_A / lora_B, plain linears) on its base layer's device; -> how many moved.
    Normally 0: peft already creates them there. Only plain LoRA linears are moved, never the 4-bit base."""
    moved = 0
    for module in model.modules():
        base = getattr(module, "base_layer", None)
        if base is None:
            continue
        weight = getattr(base, "weight", None)
        if weight is None:
            continue
        want = weight.device
        for attr in ("lora_A", "lora_B"):
            container = getattr(module, attr, None)
            for part in (container.values() if container is not None else []):
                params = list(part.parameters())
                if params and any(p.device != want for p in params):
                    part.to(want)
                    moved += 1
    return moved


class HFBackend:
    """stream(messages) yields ("token", piece) ..., ("stats", {prompt_tokens, answer_tokens, seconds,
    seconds_to_first_token}), then ("end", (text, finish_reason, seconds))."""

    def __init__(self, model, tokenizer, log=print):
        self.model, self.tok, self.log = model, tokenizer, log
        self.end_ids = [i for i in {tokenizer.convert_tokens_to_ids("<|im_end|>"), tokenizer.eos_token_id}
                        if isinstance(i, int) and i >= 0]
        self.last_stats = {}

    def prompt(self, messages):
        return render_prompt(self.tok, messages)

    def settings(self):
        g = serve_core.GENERATION
        return dict(max_new_tokens=g["max_new_tokens"], do_sample=g["do_sample"], temperature=None, top_p=None,
                    top_k=None, repetition_penalty=g["repetition_penalty"],
                    no_repeat_ngram_size=g["no_repeat_ngram_size"], eos_token_id=self.end_ids,
                    pad_token_id=self.tok.pad_token_id)

    def stream(self, messages):
        import torch
        from transformers import TextIteratorStreamer

        t0 = time.time()
        enc = self.tok(self.prompt(messages), return_tensors="pt", add_special_tokens=False).to(self.model.device)
        n_prompt = int(enc["input_ids"].shape[1])
        streamer = TextIteratorStreamer(self.tok, skip_prompt=True, skip_special_tokens=True)
        box = {}

        def run():
            try:
                with torch.no_grad():
                    box["out"] = self.model.generate(**enc, streamer=streamer, **self.settings())
            except BaseException as e:   # noqa: BLE001  re-raised below, after the streamer is released
                box["error"] = e
                streamer.end()

        th = threading.Thread(target=run, daemon=True)
        th.start()
        first = None
        for piece in streamer:
            if piece:
                if first is None:
                    first = time.time() - t0
                yield ("token", piece)
        th.join()
        if "error" in box:
            raise box["error"]
        ids = box["out"][0, n_prompt:].tolist()
        hit_end = any(i in self.end_ids for i in ids)
        text = self.tok.decode(ids, skip_special_tokens=True).strip()
        secs = time.time() - t0
        self.last_stats = {"prompt_tokens": n_prompt, "answer_tokens": len(ids), "seconds": round(secs, 2),
                           "seconds_to_first_token": round(first if first is not None else secs, 2)}
        yield ("stats", dict(self.last_stats))   # last_stats stays in the GPU worker process on ZeroGPU
        yield ("end", (text, "stop" if hit_end else "length", secs))

    def generate(self, messages):
        """-> (text, finish_reason, seconds), for the compare path."""
        final = None
        for kind, value in self.stream(messages):
            if kind == "end":
                final = value
        return final
