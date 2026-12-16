"""Reviewed drafts -> a fixed train/test split.

Only records whose review.status is "approved" or "edited" are used; needs_edit,
rejected, pending and the Claude-written gold/example files never are. The split
is stratified by category, then by audience within a category, with a fixed seed,
so the same input always gives the same split. A training record that is a
near-duplicate of a test record (word-3-gram Jaccard >= 0.6 over the dialogue, or
the same first user message for the same audience) is dropped from train, so the
test set measures answers the model has not seen.
"""
import collections
import hashlib
import json
import math
import random
import re
import unicodedata

from . import FORBIDDEN_INPUTS, TRAINABLE

WORD_RE = re.compile(r"\w+", re.UNICODE)
NEAR_DUP_JACCARD = 0.6


def read_jsonl(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def write_jsonl(path, rows):
    with open(path, "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def file_sha(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()


def trainable(records):
    """approved/edited app records only; anything Claude-written is refused outright."""
    out = []
    for r in records:
        if str(r.get("source", "")).startswith("claude") or r.get("split") == "style_ref":
            raise ValueError(f"{r.get('id')}: a Claude-written style reference is not training data")
        if (r.get("review") or {}).get("status") in TRAINABLE:
            out.append(r)
    return out


def _quota(n, frac, minimum):
    return min(n, max(minimum, int(round(n * frac))))


def _largest_remainder(total, sizes):
    """Splits `total` over groups proportionally to `sizes` (dict) -> dict of ints summing to total."""
    n = sum(sizes.values())
    raw = {k: total * v / n for k, v in sizes.items()}
    out = {k: min(sizes[k], math.floor(x)) for k, x in raw.items()}
    left = total - sum(out.values())
    for k in sorted(raw, key=lambda k: (-(raw[k] - math.floor(raw[k])), k)):
        if left <= 0:
            break
        if out[k] < sizes[k]:
            out[k] += 1
            left -= 1
    return out


def stratified_split(records, seed, test_frac=0.10, min_test_per_category=3):
    """-> (train, test). Deterministic for a given seed and input (records are sorted by id first)."""
    by_cat = collections.defaultdict(lambda: collections.defaultdict(list))
    for r in sorted(records, key=lambda r: r["id"]):
        by_cat[r["category"]][r["audience"]].append(r)
    train, test = [], []
    for cat in sorted(by_cat):
        groups = by_cat[cat]
        n_cat = sum(len(g) for g in groups.values())
        want = _quota(n_cat, test_frac, min_test_per_category)
        per_aud = _largest_remainder(want, {a: len(g) for a, g in groups.items()})
        for aud in sorted(groups):
            g = list(groups[aud])
            random.Random(f"{seed}:{cat}:{aud}").shuffle(g)
            k = per_aud[aud]
            test += g[:k]
            train += g[k:]
    return train, test


def _dialogue(rec):
    return " ".join(m["content"] for m in rec["messages"][1:])


def _shingles(text, n=3):
    words = WORD_RE.findall(unicodedata.normalize("NFC", text).casefold())
    return {tuple(words[i:i + n]) for i in range(max(1, len(words) - n + 1))}


def _first_user(rec):
    first = next(m["content"] for m in rec["messages"] if m["role"] == "user")
    return " ".join(WORD_RE.findall(unicodedata.normalize("NFC", first).casefold()))


def leaks(train, test, threshold=NEAR_DUP_JACCARD):
    """[(train_id, test_id, reason)] for shared ids and near-duplicates between the two sets."""
    out = []
    test_ids = {r["id"] for r in test}
    test_sh = [(r["id"], _shingles(_dialogue(r)), (r["audience"], _first_user(r))) for r in test]
    for r in train:
        if r["id"] in test_ids:
            out.append((r["id"], r["id"], "same id"))
            continue
        sh, key = _shingles(_dialogue(r)), (r["audience"], _first_user(r))
        for tid, tsh, tkey in test_sh:
            if key == tkey:
                out.append((r["id"], tid, "same first user message"))
                break
            inter = len(sh & tsh)
            if inter and inter / len(sh | tsh) >= threshold:
                out.append((r["id"], tid, f"word-3-gram Jaccard {inter / len(sh | tsh):.2f}"))
                break
    return out


def canonical_system(rec, prompts_cfg):
    """The record's own system prompt from system_prompts.json (age band filled in)."""
    text = prompts_cfg["prompts"][rec["system_prompt"]]
    if "{age_band}" in text:
        text = text.replace("{age_band}", prompts_cfg["age_bands"][rec["audience"]])
    return text


def make_split(reviewed_path, prompts_cfg, seed, test_frac=0.10, min_test_per_category=3):
    """-> (train, test, report). Records are copied with split = "train"/"test" and the canonical system prompt."""
    name = str(reviewed_path).replace("\\", "/").rsplit("/", 1)[-1]
    if name in FORBIDDEN_INPUTS:
        raise ValueError(f"{name} is a Claude-written style reference, never training data")
    records = read_jsonl(reviewed_path)
    usable = trainable(records)
    train, test = stratified_split(usable, seed, test_frac, min_test_per_category)
    dropped = leaks(train, test)
    drop_ids = {t for t, _, _ in dropped}
    train = [r for r in train if r["id"] not in drop_ids]
    out = {}
    for name_, rows in (("train", train), ("test", test)):
        fixed = []
        for r in rows:
            r = json.loads(json.dumps(r))
            r["split"] = name_
            sys_text = canonical_system(r, prompts_cfg)
            if r["messages"][0]["role"] != "system":
                raise ValueError(f"{r['id']}: first message is not the system prompt")
            r["messages"][0]["content"] = sys_text
            fixed.append(r)
        out[name_] = sorted(fixed, key=lambda r: r["id"])
    status = collections.Counter((r.get("review") or {}).get("status", "pending") for r in records)
    report = {
        "seed": seed, "test_fraction": test_frac, "min_test_per_category": min_test_per_category,
        "source": name, "source_sha256": file_sha(reviewed_path),
        "source_status": dict(sorted(status.items())),
        "train": len(out["train"]), "test": len(out["test"]),
        "dropped_from_train_as_near_duplicates": [{"train": a, "test": b, "why": c} for a, b, c in dropped],
        "by_category": {c: {"train": sum(1 for r in out["train"] if r["category"] == c),
                            "test": sum(1 for r in out["test"] if r["category"] == c)}
                        for c in sorted({r["category"] for r in usable})},
        "by_audience": {a: {"train": sum(1 for r in out["train"] if r["audience"] == a),
                            "test": sum(1 for r in out["test"] if r["audience"] == a)}
                        for a in sorted({r["audience"] for r in usable})},
    }
    return out["train"], out["test"], report


def readme_text(report, split_name):
    lines = [f"# Fine-tuning split `{split_name}`", "",
             "Made by `python3 -I llm/finetune/prep.py split` (deterministic: same source and seed, same split).",
             "**The test set is never trained on**: `train_job.py` refuses to start if any test id is in its",
             "training data, and `prep.py check` looks for shared ids and near-duplicates.", "",
             f"- Source: `{report['source']}`, sha256 `{report['source_sha256']}`",
             f"- Source review status: {', '.join(f'{k} {v}' for k, v in report['source_status'].items())}",
             "- Used: approved + edited only (never needs_edit, rejected, pending, gold.jsonl or example.jsonl)",
             f"- Seed `{report['seed']}`, test fraction {report['test_fraction']}, at least "
             f"{report['min_test_per_category']} test records per category, stratified by category and audience",
             f"- Train **{report['train']}**, test **{report['test']}**; "
             f"{len(report['dropped_from_train_as_near_duplicates'])} train record(s) dropped as near-duplicates of test records",
             "- System prompts are the canonical ones from `llm/data/system_prompts.json`.", "",
             "| Category | Train | Test |", "|---|---|---|"]
    for c, v in report["by_category"].items():
        lines.append(f"| {c.split('.', 1)[-1]} | {v['train']} | {v['test']} |")
    lines += ["", "| Audience | Train | Test |", "|---|---|---|"]
    for a, v in report["by_audience"].items():
        lines.append(f"| {a} | {v['train']} | {v['test']} |")
    if report["dropped_from_train_as_near_duplicates"]:
        lines += ["", "Dropped from train:", ""]
        lines += [f"- `{d['train']}` (like test `{d['test']}`: {d['why']})"
                  for d in report["dropped_from_train_as_near_duplicates"]]
    return "\n".join(lines) + "\n"
