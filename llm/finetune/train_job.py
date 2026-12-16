#!/usr/bin/env python3
"""SİMART fine-tuning job: QLoRA on one T4, then base vs tuned answers on the test set.

Started detached by llm/notebooks/finetune.ipynb with the isolated venv's Python:
    python -I -u train_job.py --config job.json
The notebook only reads the files this job writes:
    status_path   {"stage", "ok", "error", "step", "total_steps", "loss", "timings", ...}
    out_dir/loss.jsonl      one line per logged step: {"step", "epoch", "loss"} or {"step", "eval_loss"}
    out_dir/answers.jsonl   {"id", "model": "base"|"tuned", "text", "finish_reason", "seconds"}
    adapter_dir/            the LoRA adapter only (never merged weights)

Order (since 2026-12-15, after a FULL facts run ran out of memory at its first training step, after 37 minutes
of base answers): load the 4-bit base model -> PREFLIGHT: one generate on the longest test prompts (full
max_new_tokens) -> add LoRA -> PREFLIGHT: one forward+backward on the longest training batch (stage
"preflight_failed" with a clear message if either doesn't fit, within the first ~10 minutes) -> train (loss on
assistant tokens only, see simart_ft/chat.py) -> keep the adapter with the lowest validation loss -> answer the
test questions: tuned variants first, then base variants (adapter switched off). The validation slice comes out
of train; the test set is never trained on (checked below).

"answer_loss" (default on): the training loss runs the LM head only at the labelled (assistant) positions, in
float32, instead of over the whole sequence: the full-sequence logits (151k vocabulary x ~2.8k tokens, upcast
to float32, plus their gradient) were the 3 GiB allocation that failed. The preflight checks it gives the same
loss as the model's own on a short example, and falls back to the model's own loss if not.

mode "RAG_EVAL" trains nothing: it loads the 4-bit base model plus a LoRA adapter from an earlier run
(adapter_path) and answers the test questions four ways: base, base_facts, tuned, tuned_facts. The *_facts
answers get the question's top fact sections (simart_ft/retrieve.py) added to the system prompt; the
sections given to each question are written to out_dir/retrieval.jsonl.

"facts": true (SMOKE or FULL on a facts split, app_help_v2): the training records already carry their fact
block in the system prompt (simart_ft/facts_split.py). Base answers are skipped unless "facts_base" is set
(then base_facts); after training the tuned model answers each test question with its facts (tuned_facts)
and, as the control, with the plain system prompt (tuned). The job first checks that retrieval here gives
the same sections as the split recorded (status "retrieval_check").

backend "fake" runs the same steps without torch (for testing the notebook on a Mac).
"""
import argparse
import json
import math
import os

os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")   # before torch is imported
import random
import sys
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

from simart_ft.chat import build_examples, eval_items, length_stats, pad_batch, pick_max_len, render_prompt  # noqa: E402
from simart_ft.split import read_jsonl  # noqa: E402

STATUS = {}
CFG = {}


def save_status(**kw):
    STATUS.update(kw, updated=time.time())
    tmp = CFG["status_path"] + ".tmp"
    with open(tmp, "w") as f:
        json.dump(STATUS, f, indent=1)
    os.replace(tmp, CFG["status_path"])


def log(msg):
    print(msg, flush=True)


def append_jsonl(path, row):
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


def timed(name):
    class T:
        def __enter__(self):
            self.t = time.time()

        def __exit__(self, *a):
            STATUS.setdefault("timings", {})[name] = round(time.time() - self.t, 1)
    return T()


def load_data():
    train = read_jsonl(CFG["train_path"])
    test = read_jsonl(CFG["test_path"])
    leak = {r["id"] for r in train} & {r["id"] for r in test}
    if leak:
        raise SystemExit(f"REFUSING TO TRAIN: {len(leak)} test record(s) in the training data, e.g. {sorted(leak)[:3]}")
    if any(r.get("split") != "train" for r in train) or any(r.get("split") != "test" for r in test):
        raise SystemExit("REFUSING TO TRAIN: a record's split field doesn't match its file")
    rng = random.Random(CFG["seed"])
    ids = sorted({r["id"] for r in train})
    rng.shuffle(ids)
    n_val = max(8, int(round(len(ids) * CFG["val_fraction"])))
    val_ids = set(ids[:n_val])
    tr = [r for r in train if r["id"] not in val_ids]
    va = [r for r in train if r["id"] in val_ids]
    items = eval_items(test)
    if CFG.get("facts"):
        items = split_facts_items(items, test)
    elif any(r.get("rag") for r in test):
        raise SystemExit("this split has the facts in its prompts: set FACTS = True, or use app_help_v1")
    if CFG.get("n_eval"):
        items = sorted(items, key=lambda x: x["id"])
        rng2 = random.Random(CFG["seed"] + 1)
        rng2.shuffle(items)
        items = items[: CFG["n_eval"]]
    return tr, va, items


def split_facts_items(items, test_records):
    """Facts split: item["facts_context"] = the record's prompt (with facts), item["context"] = the plain one.
    Checks that retrieval in this bundle gives the sections the split recorded; writes retrieval.jsonl."""
    from simart_ft import retrieve
    from simart_ft.facts_split import strip_facts
    rag = {r["id"]: r.get("rag") for r in test_records}
    if not all(rag.values()):
        raise SystemExit("FACTS = True needs a facts split (app_help_v2: prep.py facts-split); this one has none")
    ix = retrieve.Index()
    same, differ = 0, []
    path = os.path.join(CFG["out_dir"], "retrieval.jsonl")
    for it in items:
        r = rag[it["id"]]
        it["facts_context"] = it["context"]
        it["context"] = strip_facts(it["context"], r)
        secs, _ = retrieve.facts_for(ix, it["context"], it["audience"], CFG.get("rag_k", 3),
                                     CFG.get("rag_budget_chars", 4500))
        if [x.title for x in secs] == r["sections"]:
            same += 1
        else:
            differ.append(it["id"])
        append_jsonl(path, {"id": it["id"], "sections": r["sections"],
                            "block_chars": len(it["facts_context"][0]["content"]) - r["system_chars"]})
    save_status(retrieval_check={"same": same, "different": len(differ), "examples": differ[:5]},
                retrieval={"k": CFG.get("rag_k", 3), "budget_chars": CFG.get("rag_budget_chars", 4500),
                           "from_split": True})
    if differ:
        log(f"WARNING: retrieval here differs from the split for {len(differ)} test questions "
            f"(e.g. {differ[:3]}): the bundle's retrieve.py or fact sheets are not the ones the split was made with")
    return items


FACTS_TAGS_AFTER = ("tuned_facts", "tuned")   # tuned with facts first; tuned without facts is the control


def prepare_examples(tok, tr, va):
    stats = length_stats(tr + va, tok)
    max_len = pick_max_len(stats, cap=CFG["max_len_cap"])
    train_ex, long_tr = build_examples(tr, tok, max_len)
    val_ex, long_va = build_examples(va, tok, max_len)
    save_status(stage="tokenized", lengths=stats, max_len=max_len, train_examples=len(train_ex),
                val_examples=len(val_ex), dropped_too_long=long_tr + long_va,
                train_records=len(tr), val_records=len(va))
    log(f"examples: train {len(train_ex)} (from {len(tr)} records), val {len(val_ex)} (from {len(va)} records); "
        f"tokens per example median {stats.get('median')}, max {stats.get('max')}; max_len {max_len}; "
        f"dropped as too long: {len(long_tr) + len(long_va)}")
    return train_ex, val_ex, max_len


def answer_all(gen_fn, items, model_tag, deadline):
    """gen_fn(list of items) -> list of (text, finish_reason). Writes answers.jsonl as it goes.
    For a *_facts tag each item's context is the one with the fact sections (item["facts_context"])."""
    if model_tag.endswith("_facts"):
        items = [dict(it, context=it["facts_context"]) for it in items]
    path = os.path.join(CFG["out_dir"], "answers.jsonl")
    bs = CFG["eval_batch_size"]
    done = 0
    for k in range(0, len(items), bs):
        if time.time() > deadline:
            log(f"time budget: stopped {model_tag} answers after {done} of {len(items)}")
            STATUS.setdefault("eval_truncated", {})[model_tag] = done
            break
        batch = items[k:k + bs]
        t = time.time()
        outs = gen_fn(batch)
        per = (time.time() - t) / len(batch)
        for it, (text, fin) in zip(batch, outs):
            append_jsonl(path, {"id": it["id"], "model": model_tag, "text": text, "finish_reason": fin,
                                "seconds": round(per, 2)})
        done += len(batch)
        save_status(stage=f"{model_tag}_answers", answered=done, to_answer=len(items))
        log(f"{model_tag} answers: {done}/{len(items)}")
    return done


def generation_extra():
    """Anti-loop settings, the same for the base and the tuned answers (recorded in the status file).
    Both act on the prompt tokens too: repetition_penalty mildly, no_repeat_ngram_size by forbidding any
    n-token sequence already in the prompt or answer, so it must stay well above quoted labels' length."""
    extra = {}
    if CFG.get("repetition_penalty") and CFG["repetition_penalty"] != 1.0:
        extra["repetition_penalty"] = float(CFG["repetition_penalty"])
    if CFG.get("no_repeat_ngram_size"):
        extra["no_repeat_ngram_size"] = int(CFG["no_repeat_ngram_size"])
    save_status(generation=dict(extra, do_sample=False, max_new_tokens=CFG.get("max_new_tokens")))
    return extra


# ------------------------------------------------------------------ RAG_EVAL helpers
RAG_TAGS = ("base", "base_facts", "tuned", "tuned_facts")


def load_test_items():
    items = eval_items(read_jsonl(CFG["test_path"]))
    if any(r.get("split") != "test" for r in read_jsonl(CFG["test_path"])):
        raise SystemExit("the test file has a record whose split field isn't 'test'")
    if CFG.get("n_eval"):
        items = sorted(items, key=lambda x: x["id"])
        random.Random(CFG["seed"] + 1).shuffle(items)
        items = items[: CFG["n_eval"]]
    return items


def attach_facts(items):
    """Retrieves each question's fact sections once; writes retrieval.jsonl; adds item["facts_context"]."""
    from simart_ft import retrieve
    if any(retrieve.FACTS_OPEN in it["context"][0]["content"] for it in items):
        raise SystemExit("RAG_EVAL adds the facts itself: use the plain split (app_help_v1), not a facts split")
    ix = retrieve.Index()
    k, budget = CFG.get("rag_k", 3), CFG.get("rag_budget_chars", 4500)
    path = os.path.join(CFG["out_dir"], "retrieval.jsonl")
    sizes = []
    for it in items:
        secs, it["facts_context"] = retrieve.facts_for(ix, it["context"], it["audience"], k, budget)
        block = retrieve.facts_block(secs, budget, it["audience"])
        sizes.append(len(block))
        append_jsonl(path, {"id": it["id"], "sections": [x.title for x in secs], "block_chars": len(block)})
    info = {"k": k, "budget_chars": budget, "sections_indexed": len(ix.sections),
            "mean_block_chars": round(sum(sizes) / max(1, len(sizes))), "max_block_chars": max(sizes, default=0),
            "questions_without_facts": sum(1 for it in items if "<faktlar>\n\n</faktlar>" in it["facts_context"][0]["content"])}
    save_status(retrieval=info)
    log(f"retrieval: top {k} sections within {budget} chars; fact block mean {info['mean_block_chars']} chars, "
        f"max {info['max_block_chars']}")
    return items


def find_adapter_config():
    path = CFG.get("adapter_path")
    if not path or not os.path.exists(os.path.join(path, "adapter_config.json")):
        raise SystemExit(f"RAG_EVAL needs a LoRA adapter folder with adapter_config.json; got {path!r}")
    conf = json.load(open(os.path.join(path, "adapter_config.json")))
    base = conf.get("base_model_name_or_path")
    save_status(adapter={"path": path, "base_model": base, "r": conf.get("r")})
    if base and base != CFG["model_id"]:
        raise SystemExit(f"the adapter was trained on {base}, but MODEL is {CFG['model_id']}")
    return path


def before_tags():
    """Answers before training: base (plain FULL/SMOKE); with facts only base_facts, and only if asked."""
    if CFG.get("facts"):
        return ("base_facts",) if CFG.get("facts_base") else ()
    return ("base",)


def after_tags():
    return FACTS_TAGS_AFTER if CFG.get("facts") else ("tuned",)


def answer_tags():
    """Every answer variant runs after training: tuned first (the run's purpose), then base (adapter off)."""
    return tuple(after_tags()) + tuple(before_tags())


def after_deadline(n):
    """After training: the answer variants share the time left evenly."""
    tags = answer_tags()
    left = max(1, len(tags) - n)
    return min(CFG["deadline"], time.time() + max(60.0, (CFG["deadline"] - time.time()) / left))


def longest_items(items, n):
    """The n test items with the longest prompts (with facts where the variant uses them): the preflight batch."""
    def size(it):
        ctx = it.get("facts_context") or it["context"]
        return sum(len(m["content"]) for m in ctx)
    return sorted(items, key=size, reverse=True)[:max(1, n)]


def longest_batch(examples, n):
    return sorted(examples, key=lambda e: len(e["input_ids"]), reverse=True)[:max(1, n)]


PREFLIGHT_HELP = ("Lower the memory in section 1: BATCH_SIZE = 1 with GRAD_ACCUM = 16 (same effective batch), "
                  "or MAX_LEN_CAP = 3072, or EVAL_BATCH_SIZE = 4; then run again. Nothing was answered or trained.")


def rag_budget(tag_index, deadline):
    """An even share of the time left for each of the remaining variants."""
    left = max(1, len(RAG_TAGS) - tag_index)
    return time.time() + max(60.0, (deadline - time.time()) / left)


# ------------------------------------------------------------------ fake backend (Mac tests)
def run_fake():
    from simart_ft.fake import FAKE_ANSWERS, StubTokenizer
    mode = CFG.get("fake_mode", "ok")
    tok = StubTokenizer()
    save_status(stage="loading")
    log("model ready (fake backend)")
    if mode == "load_fail":
        save_status(stage="load_failed", ok=False, error="fake load failure")
        return
    if CFG.get("mode") == "RAG_EVAL":
        find_adapter_config()
        items = attach_facts(load_test_items())
        generation_extra()
        for n, tag in enumerate(RAG_TAGS):
            if mode == "crash" and tag == "tuned":
                raise RuntimeError("fake crash while answering")
            with timed(f"{tag}_answers"):
                answer_all(lambda b, t=tag: [(FAKE_ANSWERS[t], "stop")] * len(b), items, tag,
                           min(CFG["deadline"], rag_budget(n, CFG["deadline"])))
            time.sleep(CFG.get("fake_step_s", 0.05))
        save_status(stage="done", ok=True, versions={"backend": "fake"})
        log("job done")
        return
    tr, va, items = load_data()
    train_ex, val_ex, max_len = prepare_examples(tok, tr, va)
    generation_extra()
    gen_batch = longest_items(items, CFG["eval_batch_size"])
    train_batch = longest_batch(train_ex, CFG["batch_size"])
    pre = {"generate_prompts": len(gen_batch), "train_batch": len(train_batch),
           "train_tokens": max(len(e["input_ids"]) for e in train_batch), "answer_loss": CFG.get("answer_loss", True)}
    if mode == "preflight_oom":
        save_status(stage="preflight_failed", ok=False, preflight=pre,
                    error=f"PREFLIGHT: one training step on the longest batch ({pre['train_batch']} x "
                          f"{pre['train_tokens']} tokens) does not fit in GPU memory (fake). " + PREFLIGHT_HELP)
        log("preflight failed (fake)")
        return
    save_status(stage="preflight_ok", preflight=dict(pre, ok=True))
    log(f"preflight ok (fake): {json.dumps(pre)}")
    if mode == "crash":
        raise RuntimeError("fake crash during training")
    if mode == "hang":
        save_status(stage="training")
        log("fake hang: sleeping (the notebook must stop this job)")
        time.sleep(10 ** 6)
    steps = CFG.get("max_steps") or max(1, math.ceil(len(train_ex) / (CFG["batch_size"] * CFG["grad_accum"]))) * CFG["epochs"]
    steps = min(steps, 30)
    loss_path = os.path.join(CFG["out_dir"], "loss.jsonl")
    with timed("train"):
        for s in range(1, steps + 1):
            if mode == "nan" and s == 3:
                append_jsonl(loss_path, {"step": s, "epoch": s / steps, "loss": float("nan")})
                save_status(stage="nan_loss", ok=False, error="loss became NaN at step 3 (fp16 overflow?)")
                return
            if time.time() > CFG["train_deadline"]:
                log("time budget: training stopped early")
                STATUS["train_stopped_early"] = True
                break
            loss = 2.5 * math.exp(-s / 10) + 0.4
            append_jsonl(loss_path, {"step": s, "epoch": round(s / steps * CFG["epochs"], 2), "loss": round(loss, 4)})
            save_status(stage="training", step=s, total_steps=steps, loss=round(loss, 4))
            time.sleep(CFG.get("fake_step_s", 0.05))
        append_jsonl(loss_path, {"step": steps, "eval_loss": 0.9})
    adapter = CFG.get("adapter_dir") or os.path.join(CFG["out_dir"], "adapter")
    os.makedirs(adapter, exist_ok=True)
    json.dump({"base_model_name_or_path": CFG["model_id"], "peft_type": "LORA", "r": CFG["lora_r"]},
              open(os.path.join(adapter, "adapter_config.json"), "w"))
    open(os.path.join(adapter, "adapter_model.safetensors"), "wb").write(b"\0" * 64)
    for n, tag in enumerate(answer_tags()):
        with timed(f"{tag}_answers"):
            answer_all(lambda b, t=tag: [(FAKE_ANSWERS[t], "stop")] * len(b), items, tag,
                       after_deadline(n))
    save_status(stage="done", ok=True, versions={"backend": "fake"}, eval_loss=0.9)
    log("job done")


# ------------------------------------------------------------------ real backend
def run_hf():
    import torch
    import transformers
    import peft
    from transformers import (AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, Trainer, TrainerCallback,
                              TrainingArguments)
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training

    versions = {"torch": torch.__version__, "transformers": transformers.__version__, "peft": peft.__version__}
    try:
        import bitsandbytes
        versions["bitsandbytes"] = bitsandbytes.__version__
    except Exception:   # noqa: BLE001
        pass
    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else None
    save_status(stage="loading", versions=versions, gpu=gpu)
    log(f"versions {versions}, GPU {gpu}")
    if not torch.cuda.is_available():
        save_status(stage="load_failed", ok=False, error="no CUDA GPU visible")
        return
    rag = CFG.get("mode") == "RAG_EVAL"
    if rag:
        adapter_path = find_adapter_config()
        items = attach_facts(load_test_items())
    else:
        tr, va, items = load_data()
    try:
        with timed("load"):
            tok = AutoTokenizer.from_pretrained(CFG["model_id"])
            if tok.pad_token is None:
                tok.pad_token = tok.eos_token
            bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
                                     bnb_4bit_compute_dtype=torch.float16)
            model = AutoModelForCausalLM.from_pretrained(CFG["model_id"], quantization_config=bnb,
                                                         torch_dtype=torch.float16, device_map={"": 0},
                                                         attn_implementation="sdpa")
    except Exception as e:   # noqa: BLE001
        save_status(stage="load_failed", ok=False, error=f"{type(e).__name__}: {e}"[:2000])
        log(traceback.format_exc())
        return
    log(f"model ready: {CFG['model_id']} in 4-bit (nf4, fp16 compute); "
        f"GPU memory {torch.cuda.memory_allocated() / 2**30:.1f} GiB")
    if not rag:
        train_ex, val_ex, max_len = prepare_examples(tok, tr, va)
    M = {"model": model}   # generate() uses whatever model is current (the PEFT wrapper in RAG_EVAL)
    end_ids = [i for i in {tok.convert_tokens_to_ids("<|im_end|>"), tok.eos_token_id} if isinstance(i, int) and i >= 0]

    gen_extra = generation_extra()

    def generate(batch):
        tok.padding_side = "left"
        prompts = [render_prompt(tok, it["context"]) for it in batch]
        enc = tok(prompts, return_tensors="pt", padding=True, add_special_tokens=False).to(model.device)
        lens = enc["attention_mask"].sum(dim=1).tolist()
        PROMPT_LENS.extend(int(x) for x in lens)
        with torch.no_grad():
            out = M["model"].generate(**enc, max_new_tokens=CFG["max_new_tokens"], do_sample=False, temperature=None,
                                 top_p=None, top_k=None, eos_token_id=end_ids, pad_token_id=tok.pad_token_id,
                                 **gen_extra)
        res = []
        for row in out[:, enc["input_ids"].shape[1]:]:
            ids = row.tolist()
            hit_end = any(i in end_ids for i in ids)
            text = tok.decode(ids, skip_special_tokens=True).strip()
            res.append((text, "stop" if hit_end else "length"))
        tok.padding_side = "right"
        return res

    model.eval()
    model.config.use_cache = True
    if rag:
        # warm-up: one answer must come out as text (fp16 trouble shows up here as empty or garbage output)
        warm = generate(items[:1])[0][0] if items else "x"
        log(f"warm-up answer ({len(warm)} chars): {warm[:120]!r}")
        if not warm.strip():
            save_status(stage="model_unusable", ok=False, error="the base model gives an empty answer in float16 on this GPU")
            return
        run_rag_eval(M, generate, items, adapter_path)
        return
    total_gib = torch.cuda.get_device_properties(0).total_memory / 2**30
    pre = {"gpu_gib": round(total_gib, 2), "answer_loss": bool(CFG.get("answer_loss", True))}

    def fail_preflight(what, e):
        torch.cuda.empty_cache()
        save_status(stage="preflight_failed", ok=False, preflight=pre,
                    error=f"PREFLIGHT: {what} does not fit in GPU memory ({type(e).__name__}: {str(e)[:300]}). "
                          + PREFLIGHT_HELP)
        log(f"PREFLIGHT FAILED: {what}\n{traceback.format_exc()}")

    # ---- preflight 1: generate on the longest test prompts (the answer batch size, full max_new_tokens);
    # doubles as the warm-up (fp16 trouble shows up as empty output)
    gen_batch = longest_items(items, CFG["eval_batch_size"])
    if CFG.get("facts"):
        gen_batch = [dict(it, context=it["facts_context"]) for it in gen_batch]
    save_status(stage="preflight", preflight=pre)
    torch.cuda.reset_peak_memory_stats()
    try:
        with timed("preflight_generate"):
            outs = generate(gen_batch)
    except torch.OutOfMemoryError as e:
        fail_preflight(f"answering the {len(gen_batch)} longest test prompts at once (EVAL_BATCH_SIZE)", e)
        return
    pre.update(generate_prompts=len(gen_batch), generate_prompt_tokens=max(PROMPT_LENS[-len(gen_batch):]),
               generate_peak_gib=round(torch.cuda.max_memory_allocated() / 2**30, 2))
    del PROMPT_LENS[:]
    warm = outs[0][0]
    log(f"preflight generate ok: {len(gen_batch)} prompts, longest {pre['generate_prompt_tokens']} tokens, "
        f"peak {pre['generate_peak_gib']} GiB of {total_gib:.1f}; first answer: {warm[:100]!r}")
    if not any(o[0].strip() for o in outs):
        save_status(stage="model_unusable", ok=False, error="the base model gives empty answers in float16 on this GPU")
        return

    # ---- LoRA training
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True,
                                            gradient_checkpointing_kwargs={"use_reentrant": False})
    model.config.use_cache = False
    lcfg = LoraConfig(r=CFG["lora_r"], lora_alpha=CFG["lora_alpha"], lora_dropout=CFG["lora_dropout"], bias="none",
                      task_type="CAUSAL_LM", target_modules=CFG["target_modules"])
    model = get_peft_model(model, lcfg)
    for prm in model.parameters():   # fp16 mixed precision needs fp32 trainable weights ("unscale FP16 gradients")
        if prm.requires_grad and prm.dtype != torch.float32:
            prm.data = prm.data.float()
    trainable, total = model.get_nb_trainable_parameters()
    log(f"LoRA: {trainable / 1e6:.1f} M trainable parameters of {total / 1e9:.2f} B")
    STATUS["trainable_params"] = trainable

    class DS(torch.utils.data.Dataset):
        def __init__(self, ex):
            self.ex = ex

        def __len__(self):
            return len(self.ex)

        def __getitem__(self, i):
            return {"input_ids": self.ex[i]["input_ids"], "labels": self.ex[i]["labels"]}

    def collate(batch):
        b = pad_batch(batch, tok.pad_token_id)
        return {k: torch.tensor(v) for k, v in b.items()}

    loss_path = os.path.join(CFG["out_dir"], "loss.jsonl")
    started = time.time()

    class Watch(TrainerCallback):
        def on_log(self, args, state, control, logs=None, **kw):
            logs = logs or {}
            if "loss" in logs:
                append_jsonl(loss_path, {"step": state.global_step, "epoch": round(state.epoch or 0, 3),
                                         "loss": logs["loss"], "lr": logs.get("learning_rate")})
                if not math.isfinite(logs["loss"]):
                    STATUS["nan"] = True
                    control.should_training_stop = True
            if "eval_loss" in logs:
                append_jsonl(loss_path, {"step": state.global_step, "epoch": round(state.epoch or 0, 3),
                                         "eval_loss": logs["eval_loss"]})
                log(f"eval_loss {logs['eval_loss']:.4f} at step {state.global_step}")
            el = time.time() - started
            eta = el / max(1, state.global_step) * (state.max_steps - state.global_step)
            save_status(stage="training", step=state.global_step, total_steps=state.max_steps,
                        loss=logs.get("loss", STATUS.get("loss")), eta_min=round(eta / 60, 1))
            if "loss" in logs:
                log(f"step {state.global_step}/{state.max_steps} loss {logs['loss']:.4f} "
                    f"(epoch {state.epoch:.2f}, ~{eta / 60:.0f} min left)")

        def on_step_end(self, args, state, control, **kw):
            if time.time() > CFG["train_deadline"]:
                if not STATUS.get("train_stopped_early"):
                    log("time budget: stopping training early (the adapter so far is kept)")
                STATUS["train_stopped_early"] = True
                control.should_training_stop = True

    smoke = bool(CFG.get("max_steps"))
    targs = dict(output_dir=CFG["ckpt_dir"], per_device_train_batch_size=CFG["batch_size"],
                 per_device_eval_batch_size=CFG["batch_size"], gradient_accumulation_steps=CFG["grad_accum"],
                 learning_rate=CFG["lr"], lr_scheduler_type="cosine", warmup_ratio=0.05, weight_decay=0.0,
                 logging_steps=1 if smoke else CFG["logging_steps"], fp16=True, bf16=False,
                 optim="paged_adamw_8bit", max_grad_norm=1.0, report_to="none", group_by_length=True,
                 remove_unused_columns=False, dataloader_num_workers=0, seed=CFG["seed"],
                 gradient_checkpointing=True, gradient_checkpointing_kwargs={"use_reentrant": False})
    if smoke:
        targs.update(max_steps=CFG["max_steps"], eval_strategy="no", save_strategy="no")
    else:
        targs.update(num_train_epochs=CFG["epochs"], eval_strategy="epoch", save_strategy="epoch",
                     save_total_limit=2, load_best_model_at_end=True, metric_for_best_model="eval_loss",
                     greater_is_better=False)
    import torch.nn.functional as F
    use_answer_loss = {"on": bool(CFG.get("answer_loss", True))}

    def answer_loss_sum(mdl, inputs):
        """Sum of the cross-entropy over the labelled next-token positions, and their count. The LM head runs
        only on those positions (in float32), not on the whole sequence."""
        core = mdl.get_base_model() if hasattr(mdl, "get_base_model") else mdl
        hidden = core.model(input_ids=inputs["input_ids"], attention_mask=inputs["attention_mask"],
                            use_cache=False).last_hidden_state
        tgt = inputs["labels"][:, 1:]
        mask = tgt.ne(-100)
        logits = core.lm_head(hidden[:, :-1][mask]).float()
        return F.cross_entropy(logits, tgt[mask], reduction="sum"), mask.sum()

    class AnswerLossTrainer(Trainer):
        def compute_loss(self, model, inputs, return_outputs=False, num_items_in_batch=None):
            if not use_answer_loss["on"]:
                return super().compute_loss(model, inputs, return_outputs=return_outputs,
                                            num_items_in_batch=num_items_in_batch)
            total, n = answer_loss_sum(model, inputs)
            if num_items_in_batch is not None and getattr(self, "model_accepts_loss_kwargs", False):
                loss = total / num_items_in_batch          # token-weighted over the accumulated batch, like HF's
            else:
                loss = total / n.clamp(min=1)
            return (loss, {"loss": loss}) if return_outputs else loss

    trainer = AnswerLossTrainer(model=model, args=TrainingArguments(**targs), train_dataset=DS(train_ex),
                                eval_dataset=DS(val_ex), data_collator=collate, callbacks=[Watch()])

    # ---- preflight 2: the answer-only loss equals the model's own (short example), then one forward+backward on
    # the longest training batch
    dev = model.device if hasattr(model, "device") else "cuda"
    to_dev = lambda b: {k: v.to(dev) for k, v in collate(b).items()}   # noqa: E731
    save_status(stage="preflight", preflight=pre)
    if use_answer_loss["on"]:
        short = to_dev(sorted(train_ex, key=lambda e: len(e["input_ids"]))[len(train_ex) // 4: len(train_ex) // 4 + 1])
        model.eval()   # no dropout, so the two losses are comparable
        try:
            with torch.no_grad(), torch.autocast("cuda", dtype=torch.float16):
                ref = model(**short).loss.float().item()
                total, n = answer_loss_sum(model, short)
                mine = (total / n).item()
            pre["answer_loss_check"] = {"model_loss": round(ref, 5), "answer_loss": round(mine, 5)}
            if not (math.isfinite(mine) and abs(mine - ref) <= 0.02 * max(1.0, abs(ref))):
                use_answer_loss["on"] = False
                log(f"WARNING: answer-only loss {mine:.4f} != model loss {ref:.4f}: using the model's own loss")
        except Exception as e:   # noqa: BLE001  e.g. another model layout: fall back to the model's own loss
            use_answer_loss["on"] = False
            pre["answer_loss_check"] = {"error": f"{type(e).__name__}: {str(e)[:200]}"}
            log(f"WARNING: answer-only loss unavailable ({type(e).__name__}: {e}): using the model's own loss")
        pre["answer_loss"] = use_answer_loss["on"]
    batch = longest_batch(train_ex, CFG["batch_size"])
    pre.update(train_batch=len(batch), train_tokens=max(len(e["input_ids"]) for e in batch))
    model.train()
    torch.cuda.empty_cache()
    torch.cuda.reset_peak_memory_stats()
    try:
        with timed("preflight_train_step"):
            with torch.autocast("cuda", dtype=torch.float16):
                loss = trainer.compute_loss(model, to_dev(batch))
            loss.backward()
    except torch.OutOfMemoryError as e:
        model.zero_grad(set_to_none=True)
        fail_preflight(f"one training step on the longest batch ({pre['train_batch']} x {pre['train_tokens']} "
                       f"tokens, BATCH_SIZE {CFG['batch_size']})", e)
        return
    peak = torch.cuda.max_memory_allocated() / 2**30
    model.zero_grad(set_to_none=True)
    del loss
    torch.cuda.empty_cache()
    pre.update(train_peak_gib=round(peak, 2), ok=peak < total_gib - 1.0)
    log(f"preflight train step ok: {pre['train_batch']} x {pre['train_tokens']} tokens, peak {peak:.2f} GiB of "
        f"{total_gib:.1f} (answer-only loss: {use_answer_loss['on']})")
    if not pre["ok"]:
        save_status(stage="preflight_failed", ok=False, preflight=pre,
                    error=f"PREFLIGHT: one training step on the longest batch peaks at {peak:.2f} GiB of "
                          f"{total_gib:.1f}: too close to the limit (optimizer state and fragmentation come on "
                          f"top). " + PREFLIGHT_HELP)
        return
    save_status(stage="training", step=0, preflight=pre)
    with timed("train"):
        trainer.train()
    if STATUS.get("nan"):
        save_status(stage="nan_loss", ok=False, error="the training loss became NaN or infinite (fp16 overflow?). "
                    "Try a lower LR in section 1.")
        return
    with timed("final_eval_loss"):
        ev = trainer.evaluate()
    append_jsonl(loss_path, {"step": trainer.state.global_step, "eval_loss": ev.get("eval_loss"), "final": True})
    STATUS["eval_loss"] = ev.get("eval_loss")
    STATUS["best_checkpoint"] = trainer.state.best_model_checkpoint
    log(f"validation loss of the kept adapter: {ev.get('eval_loss')}")
    adapter = CFG.get("adapter_dir") or os.path.join(CFG["out_dir"], "adapter")
    trainer.model.save_pretrained(adapter)   # LoRA weights + adapter_config.json only
    log(f"adapter saved: {adapter}")

    model = trainer.model
    M["model"] = model
    trainer.optimizer = None   # the answers need no optimizer state
    torch.cuda.empty_cache()
    model.eval()
    model.config.use_cache = True
    try:
        model.gradient_checkpointing_disable()
    except Exception:   # noqa: BLE001
        pass
    for n, tag in enumerate(answer_tags()):
        del PROMPT_LENS[:]
        with timed(f"{tag}_answers"):
            if tag.startswith("base"):
                with model.disable_adapter():   # the base model: LoRA switched off
                    answer_all(generate, items, tag, after_deadline(n))
            else:
                answer_all(generate, items, tag, after_deadline(n))
        if PROMPT_LENS:
            STATUS.setdefault("prompt_tokens", {})[tag] = {"mean": round(sum(PROMPT_LENS) / len(PROMPT_LENS)),
                                                           "max": max(PROMPT_LENS)}
    save_status(stage="done", ok=True)
    log("job done")


PROMPT_LENS = []


def run_rag_eval(M, generate, items, adapter_path):
    """No training: base and tuned answers, each without and with the fact sections."""
    from peft import PeftModel
    with timed("load_adapter"):
        model = PeftModel.from_pretrained(M["model"], adapter_path, is_trainable=False)
    model.eval()
    M["model"] = model
    log(f"adapter loaded from {adapter_path}")
    for n, tag in enumerate(RAG_TAGS):
        del PROMPT_LENS[:]
        dl = min(CFG["deadline"], rag_budget(n, CFG["deadline"]))
        with timed(f"{tag}_answers"):
            if tag.startswith("base"):
                with model.disable_adapter():
                    answer_all(generate, items, tag, dl)
            else:
                answer_all(generate, items, tag, dl)
        if PROMPT_LENS:
            STATUS.setdefault("prompt_tokens", {})[tag] = {"mean": round(sum(PROMPT_LENS) / len(PROMPT_LENS)),
                                                           "max": max(PROMPT_LENS)}
            save_status()
    save_status(stage="done", ok=True)
    log("job done")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    args = ap.parse_args()
    CFG.update(json.load(open(args.config)))
    os.makedirs(CFG["out_dir"], exist_ok=True)
    for f in ("answers.jsonl", "loss.jsonl", "retrieval.jsonl"):
        p = os.path.join(CFG["out_dir"], f)
        if os.path.exists(p):
            os.remove(p)
    save_status(stage="starting", ok=False, started=time.time(), model_id=CFG["model_id"], mode=CFG.get("mode"))
    try:
        run_fake() if CFG["backend"] == "fake" else run_hf()
    except SystemExit as e:
        save_status(stage="error", ok=False, error=str(e))
        log(str(e))
    except BaseException as e:   # noqa: BLE001  the notebook must always get a status
        save_status(stage="error", ok=False, error=f"{type(e).__name__}: {e}"[:2000])
        log(traceback.format_exc())
        raise


if __name__ == "__main__":
    main()
