"""Runs the generator in its own process, with the Python of a separate virtual environment.

Why: installing vLLM into the notebook kernel's own environment replaces torch, numpy and the
kernel's own dependencies under the running kernel, and Kaggle's kernel dies ("Kernel died
unexpectedly"). So the notebook kernel never imports vllm or torch: it writes a small JSON config
and starts this script with the venv's python. Post-processing stays in the kernel (stdlib only).

    <venv>/bin/python -I -u run_gen_job.py --config job.json

Config keys:
  backend         "vllm" | "transformers" | "fake" (fake: canned outputs, to test without a GPU)
  model_id        generator repo id (recorded on every raw row)
  tensor_parallel GPUs per engine (2 for 32B on two T4s; 1 for one 14B engine per T4)
  shard           {"index": i, "count": n}: this job takes every n-th draft starting at i
                  (two jobs, one per GPU, split the plan between them)
  done_paths      raw files of every job (all shards, earlier runs): drafts already in any of them are skipped
  phases          list of {"name": "smoke"|"probe"|"full", "raw_path": str, "n": int (smoke/probe only)}
                  smoke = the stratified smoke subset; probe = the first n drafts of the plan in plan order
                  (category-grouped like the full run, so its speed is representative); full = the whole plan
  deadline        unix time after which no new batch starts (null = none)
  batch_size, max_model_len, gpu_memory_utilization, max_num_seqs, enforce_eager,
  temperature, top_p, top_k
  guided_json     true (default): vLLM's JSON-schema guided decoding (structured_outputs, or guided_decoding
                  on older vLLM) forces the {"turns": [...], "reviewer_note": ...} shape; turned off automatically
                  when the installed vLLM can't do it
  fold_system     true for chat templates without a system role (Gemma): the system text opens the first user turn
  llm_kwargs      extra keyword arguments for vllm.LLM (e.g. {"limit_mm_per_prompt": {"image": 0}} for Gemma 3)
  tasks           optional list of tasks to generate (e.g. ["app_help"]); draft ids are unchanged
  status_path     where the result JSON goes
  test_linger_child_seconds, test_hang_after_done_seconds   (fake backend only: simulate the
                  vLLM shutdown problems the notebook must survive)

Exit codes: 0 ok, 3 the model failed to load (the notebook may retry with enforce_eager), 1 other error
(stage "model_unusable": it loaded, but its warm-up answers were empty or garbage; no retry).
The process always ends with os._exit after its status is written: vLLM's worker processes can keep
the interpreter's shutdown waiting forever, and the notebook must never wait on that.
Checkpointing and resume are run_generation's: every batch is appended to raw_path and fsynced, and a
rerun skips the drafts already there.
"""
import argparse
import json
import os
import pathlib
import subprocess
import sys
import time
import traceback

GEN_DIR = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(GEN_DIR))
sys.dont_write_bytecode = True

from simart_gen.plan import load_specs, plan_all, smoke_subset  # noqa: E402
from simart_gen.prompts import PromptContext  # noqa: E402
from simart_gen.run import done_ids, run_generation  # noqa: E402
from simart_gen.post import chat_schema  # noqa: E402

EXIT_LOAD_FAILED = 3
TOO_LONG = "__SKIPPED_PROMPT_TOO_LONG__"


def log(*a):
    print(*a, flush=True)


def hard_exit(code):
    """Ends the process now. Normal interpreter shutdown can hang on vLLM's workers."""
    try:
        sys.stdout.flush()
        sys.stderr.flush()
    finally:
        os._exit(code)


def guided_params_factory(cfg):
    """Returns (kind, fn) where fn(schema) -> extra SamplingParams kwargs for JSON-schema guided decoding.
    Newer vLLM: structured_outputs=StructuredOutputsParams(json=...); older: guided_decoding=GuidedDecodingParams(json=...).
    Whitespace outside strings is switched off where supported (disable_any_whitespace): with it allowed, the
    grammar lets the model pad with spaces and newlines until max_tokens runs out (outputs cut off mid-answer).
    kind is None when guided decoding is off or not available in the installed vLLM."""
    if not cfg.get("guided_json", True):
        return None, lambda schema: {}
    for mod_name, key in (("StructuredOutputsParams", "structured_outputs"), ("GuidedDecodingParams", "guided_decoding")):
        try:
            cls = getattr(__import__("vllm.sampling_params", fromlist=[mod_name]), mod_name)
        except (ImportError, AttributeError):
            continue
        try:
            cls(json={"type": "object"}, disable_any_whitespace=True)
            return key + "+compact", (lambda schema, c=cls, k=key: {k: c(json=schema, disable_any_whitespace=True)})
        except TypeError:
            return key, (lambda schema, c=cls, k=key: {k: c(json=schema)})
    return None, lambda schema: {}


class ModelUnusable(RuntimeError):
    """The model loaded but produces nothing usable (e.g. Gemma in float16 on a T4: empty or NaN output)."""


def fold_system(messages):
    """For chat templates without a system role (Gemma): the system text goes first in the first user turn."""
    if not messages or messages[0]["role"] != "system":
        return messages
    sys_text, rest = messages[0]["content"], [dict(m) for m in messages[1:]]
    if rest and rest[0]["role"] == "user":
        rest[0]["content"] = sys_text + "\n\n" + rest[0]["content"]
    else:
        rest.insert(0, {"role": "user", "content": sys_text})
    return rest


def sanity_check(texts):
    """Raises ModelUnusable when the warm-up answers are empty or garbage (float16 overflow shows up this way)."""
    import re
    clean = [re.sub(r"<[a-z_0-9]+>", "", t).strip() for t in texts]   # <pad>, <unused12>: special tokens only
    bad = [t for t in clean if len(t) < 3 or t.count("\ufffd") > 2 or len(set(t)) < 3]
    if len(bad) == len(texts):
        raise ModelUnusable("the model's warm-up answers are empty or garbage " + repr([t[:60] for t in texts])
                            + ": this model does not work in float16 on this GPU (known for Gemma on T4)")


def make_vllm(cfg, plan):
    from vllm import LLM, SamplingParams
    tp = cfg.get("tensor_parallel", 2)
    log(f"vLLM: tensor_parallel={tp}, enforce_eager={cfg['enforce_eager']}, "
        f"CUDA_VISIBLE_DEVICES={os.environ.get('CUDA_VISIBLE_DEVICES', 'all')}")
    llm = LLM(model=cfg["model_id"], tensor_parallel_size=tp, dtype="float16",
              max_model_len=cfg["max_model_len"], gpu_memory_utilization=cfg["gpu_memory_utilization"],
              enable_prefix_caching=True, max_num_seqs=cfg["max_num_seqs"],
              disable_custom_all_reduce=True,   # T4s on Kaggle have no NVLink/P2P
              enforce_eager=cfg["enforce_eager"], **(cfg.get("llm_kwargs") or {}))
    tok = llm.get_tokenizer()

    def template(messages):
        if cfg.get("fold_system"):
            messages = fold_system(messages)
        return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)

    warm = [template([{"role": "system", "content": "Qısa cavab ver."}, {"role": "user", "content": q}])
            for q in ("Salam! Bir cümlə ilə özünü təqdim et.", "Xəzər dənizi haradadır?")]
    texts = [o.outputs[0].text for o in llm.generate(warm, SamplingParams(temperature=0, max_tokens=40), use_tqdm=False)]
    log(f"warm-up answers: {[t.strip()[:80] for t in texts]}")
    sanity_check(texts)
    turns_of = {d["draft_id"]: d.get("n_user_turns", 1) for d in plan}
    kind, guided = guided_params_factory(cfg)
    if kind:
        # one tiny request first: an engine without a JSON backend fails here, not in the middle of a batch
        try:
            llm.generate(["{"], [SamplingParams(max_tokens=8, **guided(chat_schema(1)))], use_tqdm=False)
            log(f"guided JSON decoding on ({kind}): every output follows the turns schema")
        except Exception as e:   # noqa: BLE001
            log(f"guided JSON decoding not available ({type(e).__name__}: {str(e)[:200]}); continuing without it")
            kind, guided = None, (lambda schema: {})
    else:
        log("guided JSON decoding off (setting, or not in this vLLM); outputs are parsed as before")
    cfg["_guided_kind"] = kind

    def generate(reqs):
        prompts = [template(r["messages"]) for r in reqs]
        out = [None] * len(reqs)
        run_idx, run_prompts, params = [], [], []
        for i, (r, p) in enumerate(zip(reqs, prompts)):
            n = len(tok(p).input_ids)
            if n + r["max_new_tokens"] > cfg["max_model_len"]:
                # would make vLLM refuse the whole batch: recorded as a reject instead
                out[i] = (f"{TOO_LONG} prompt {n} tokens + {r['max_new_tokens']} > max_model_len {cfg['max_model_len']}", 0)
                continue
            run_idx.append(i)
            run_prompts.append(p)
            params.append(SamplingParams(temperature=cfg["temperature"], top_p=cfg["top_p"], top_k=cfg["top_k"],
                                         max_tokens=r["max_new_tokens"], seed=r["seed"],
                                         **guided(chat_schema(turns_of.get(r["draft_id"], 1)))))
        if run_prompts:
            for i, o in zip(run_idx, llm.generate(run_prompts, params, use_tqdm=False)):
                out[i] = (o.outputs[0].text, len(o.outputs[0].token_ids))
        return out
    return generate


def make_transformers(cfg, chunk=4):
    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    tok = AutoTokenizer.from_pretrained(cfg["model_id"])
    tok.padding_side = "left"
    model = AutoModelForCausalLM.from_pretrained(
        cfg["model_id"], device_map="auto", torch_dtype=torch.float16,
        quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4",
                                               bnb_4bit_compute_dtype=torch.float16))

    def generate(reqs):
        out = []
        for i in range(0, len(reqs), chunk):
            part = reqs[i:i + chunk]
            texts = [tok.apply_chat_template(r["messages"], tokenize=False, add_generation_prompt=True,
                                             enable_thinking=False) for r in part]
            enc = tok(texts, return_tensors="pt", padding=True).to(model.device)
            torch.manual_seed(part[0]["seed"])
            gen = model.generate(**enc, max_new_tokens=max(r["max_new_tokens"] for r in part), do_sample=True,
                                 temperature=cfg["temperature"], top_p=cfg["top_p"], top_k=cfg["top_k"],
                                 pad_token_id=tok.pad_token_id)
            for j in range(len(part)):
                ids = gen[j, enc["input_ids"].shape[1]:]
                ids = ids[ids != tok.pad_token_id]
                out.append((tok.decode(ids, skip_special_tokens=True), int(ids.shape[0])))
        return out
    return generate


def make_fake(plan):
    """Canned placeholder outputs from the test suite (marked "SAXTA"); never training text."""
    sys.path.insert(0, str(GEN_DIR / "tests"))
    from test_pipeline import FakeGenerator
    return FakeGenerator(plan)


def main(cfg):
    status = {"ok": False, "stage": "start", "phases": {}, "pid": os.getpid()}

    def save():
        tmp = cfg["status_path"] + ".tmp"
        pathlib.Path(tmp).write_text(json.dumps(status, indent=1), encoding="utf-8")
        os.replace(tmp, cfg["status_path"])

    try:
        common, cats = load_specs()
        ctx = PromptContext(common, cats)
        plan = plan_all(common, cats)
        if cfg.get("tasks"):   # a subset of the tasks; draft ids stay those of the full plan
            plan = [d for d in plan if d["task"] in cfg["tasks"]]
            log(f"tasks {list(cfg['tasks'])}: {len(plan)} drafts")
        shard = cfg.get("shard") or {"index": 0, "count": 1}

        def mine(drafts):
            return [d for j, d in enumerate(drafts) if j % shard["count"] == shard["index"]]

        log(f"{len(plan)} drafts planned; backend {cfg['backend']}, model {cfg['model_id']}, "
            f"shard {shard['index'] + 1}/{shard['count']}")
        status["stage"] = "load"
        save()
        t0 = time.time()
        try:
            if cfg["backend"] == "vllm":
                generate = make_vllm(cfg, plan)
            elif cfg["backend"] == "transformers":
                generate = make_transformers(cfg)
            elif cfg["backend"] == "fake":
                generate = make_fake(plan)
            else:
                raise ValueError(f"unknown backend {cfg['backend']!r}")
        except ModelUnusable as e:   # loading again (eager) would not help
            log(f"MODEL UNUSABLE: {e}")
            status.update(stage="model_unusable", error=str(e)[:2000])
            save()
            return 1
        except Exception as e:
            traceback.print_exc()
            status.update(stage="load_failed", error=repr(e)[:2000])
            save()
            return EXIT_LOAD_FAILED
        status["load_seconds"] = round(time.time() - t0, 1)
        status["guided_json"] = cfg.get("_guided_kind")
        log(f"generator ready in {status['load_seconds']} s")

        for ph in cfg["phases"]:
            status["stage"] = ph["name"]
            save()
            if ph["name"] == "smoke":
                drafts = mine(smoke_subset(plan, ph["n"]))
            elif ph["name"] == "probe":
                drafts = mine(plan[:ph["n"]])
            else:
                drafts = mine(plan)
            # drafts finished by any job (other GPU, earlier run, other model) are not generated again
            done = set()
            for p in cfg.get("done_paths", []):
                if p != ph["raw_path"] and os.path.exists(p):
                    done |= done_ids(p)
            drafts = [d for d in drafts if d["draft_id"] not in done]
            os.makedirs(os.path.dirname(ph["raw_path"]), exist_ok=True)
            st = run_generation(drafts, ctx, generate, ph["raw_path"], cfg["model_id"],
                                batch_size=cfg["batch_size"],
                                deadline=cfg.get("deadline") if ph["name"] == "full" else None, log=log)
            status["phases"][ph["name"]] = st
            save()
            log(f"{ph['name']}: {st}")
        if cfg["backend"] == "fake" and cfg.get("test_linger_child_seconds"):
            # a child that keeps the log open after this process ends, like a stuck vLLM worker
            subprocess.Popen([sys.executable, "-c", f"import time; time.sleep({cfg['test_linger_child_seconds']})"])
        status.update(ok=True, stage="done")
        save()
        log("job done")
        if cfg["backend"] == "fake" and cfg.get("test_hang_after_done_seconds"):
            time.sleep(cfg["test_hang_after_done_seconds"])   # like a shutdown that never returns
        return 0
    except BaseException as e:
        traceback.print_exc()
        status.update(stage="error", error=repr(e)[:2000])
        save()
        return 1


if __name__ == "__main__":  # needed: vLLM starts its workers with "spawn"
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    config = json.loads(pathlib.Path(ap.parse_args().config).read_text(encoding="utf-8"))
    code = 1
    try:
        code = main(config)
    finally:
        hard_exit(code)
