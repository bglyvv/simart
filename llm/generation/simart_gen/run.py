"""Batch generation with checkpointing, independent of the inference backend.

generate_fn(batch) gets a list of dicts {"draft_id", "messages", "seed", "max_new_tokens"}
and returns a list of (text, n_output_tokens). The Kaggle notebook passes a
vLLM or transformers implementation; the tests pass a fake one.

Every finished batch is appended to raw.jsonl and flushed to disk, so a cut
session loses at most one batch. On restart, draft ids already in raw.jsonl
are skipped.
"""
import json
import os
import time

from .prompts import build_messages, prompt_sha


def read_jsonl(path):
    rows = []
    if not os.path.exists(path):
        return rows
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError:
                # a line half-written when the session died: ignore it, it will be regenerated
                continue
    return rows


def write_jsonl(path, rows):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    os.replace(tmp, path)


def drop_partial_tail(path):
    """If the session died mid-write, the file ends without a newline: cut that partial line off
    so the next append starts on a clean line."""
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return
    with open(path, "rb+") as f:
        f.seek(-1, os.SEEK_END)
        if f.read(1) == b"\n":
            return
        f.seek(0)
        data = f.read()
        cut = data.rfind(b"\n") + 1
        f.seek(cut)
        f.truncate()


def done_ids(raw_path):
    return {r["draft_id"] for r in read_jsonl(raw_path) if "draft_id" in r}


def run_generation(drafts, ctx, generate_fn, raw_path, model_id, batch_size=64,
                   deadline=None, log=print, max_drafts=None):
    """Generates every draft not yet in raw_path. Returns stats."""
    drop_partial_tail(raw_path)
    done = done_ids(raw_path)
    todo = [d for d in drafts if d["draft_id"] not in done]
    if max_drafts is not None:
        todo = todo[:max_drafts]
    log(f"{len(done)} already done, {len(todo)} to generate")
    stats = {"generated": 0, "tokens": 0, "seconds": 0.0, "stopped_early": False}
    t0 = time.time()
    with open(raw_path, "a", encoding="utf-8") as out:
        for b in range(0, len(todo), batch_size):
            if deadline and time.time() > deadline:
                stats["stopped_early"] = True
                log("time budget reached: stopping cleanly; run again to resume")
                break
            batch = todo[b:b + batch_size]
            reqs = []
            for d in batch:
                msgs, _ = build_messages(d, ctx)
                reqs.append({"draft_id": d["draft_id"], "messages": msgs, "seed": d["seed"],
                             "max_new_tokens": d["max_new_tokens"],
                             "prompt_sha": prompt_sha(msgs)})
            tb = time.time()
            results = generate_fn(reqs)
            if len(results) != len(batch):
                raise RuntimeError("generate_fn returned the wrong number of outputs")
            for d, r, (text, ntok) in zip(batch, reqs, results):
                out.write(json.dumps({"draft_id": d["draft_id"], "model": model_id, "prompt_sha": r["prompt_sha"],
                                      "n_tokens": ntok, "raw": text}, ensure_ascii=False) + "\n")
                stats["tokens"] += ntok or 0
            out.flush()
            os.fsync(out.fileno())
            stats["generated"] += len(batch)
            dt = time.time() - tb
            elapsed = time.time() - t0
            rate = stats["tokens"] / elapsed if elapsed else 0
            left = len(todo) - stats["generated"]
            per = elapsed / stats["generated"]
            log(f"batch {b // batch_size + 1}: {len(batch)} drafts in {dt:.0f}s | total {stats['generated']}/{len(todo)}"
                f" | {rate:.0f} output tok/s | ETA {left * per / 3600:.1f} h")
    stats["seconds"] = time.time() - t0
    return stats
