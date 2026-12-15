"""Post-processing: raw generator text -> checked draft records.

Steps for every raw output:
  1. parse: drop any <think> block and code fence, take the first JSON object
  2. build the SCHEMA.md record (canonical system prompt added here, not by the
     generator), tagged source "qwen_draft", review.status "pending"
  3. validate with llm/scripts/validate_data.py (format, language, length,
     placeholders, staff routes, personal data)
  4. app_help only: flag routes and quoted labels not found in the fact sheets
  5. near-duplicate removal within each category

Valid drafts go to drafts.jsonl, the rest to rejected.jsonl with reasons, and
counts to summary.json.
"""
import collections
import hashlib
import importlib.util
import json
import re

from . import VALIDATOR_FILE, SOURCE_DRAFT
from .facts import knowledge_corpus

_validator = None


def validator():
    global _validator
    if _validator is None:
        spec = importlib.util.spec_from_file_location("simart_validate_data", VALIDATOR_FILE)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _validator = mod
    return _validator


# ------------------------------------------------------------------ parsing
THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL)
FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.MULTILINE)


def chat_schema(n_user_turns):
    """JSON schema for the generator's answer (guided decoding in vLLM): {"turns": [...], "reviewer_note": "..."}
    with exactly 2 * n_user_turns turns. Alternation and the first/last role are checked after parsing."""
    n = 2 * max(1, int(n_user_turns or 1))
    turn = {"type": "object",
            "properties": {"role": {"type": "string", "enum": ["user", "assistant"]},
                           "content": {"type": "string", "minLength": 1}},
            "required": ["role", "content"], "additionalProperties": False}
    return {"type": "object",
            "properties": {"turns": {"type": "array", "items": turn, "minItems": n, "maxItems": n},
                           "reviewer_note": {"type": "string"}},
            "required": ["turns", "reviewer_note"], "additionalProperties": False}


def extract_json(raw):
    text = THINK_RE.sub("", raw or "").strip()
    text = FENCE_RE.sub("", text).strip()
    start = text.find("{")
    if start < 0:
        raise ValueError("no JSON object in the output")
    depth, in_str, esc = 0, False, False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                try:
                    return json.loads(text[start:i + 1])
                except json.JSONDecodeError as e:
                    raise ValueError(f"invalid JSON: {e}")
    raise ValueError("unterminated JSON object (output cut off?)")


# ------------------------------------------------------------------ records
def split_for(rec_id):
    """Provisional split from the id's hash (10% test, 5% val). The final
    stratified split is made when the training set is assembled."""
    h = int(hashlib.sha1(rec_id.encode("utf-8")).hexdigest(), 16) % 100
    return "test" if h < 10 else "val" if h < 15 else "train"


def _turns_from_chat(obj, draft):
    turns = obj.get("turns")
    if not isinstance(turns, list) or not turns:
        raise ValueError("'turns' missing or empty")
    out = []
    for t in turns:
        if not isinstance(t, dict) or t.get("role") not in ("user", "assistant") or not isinstance(t.get("content"), str):
            raise ValueError("each turn needs role user|assistant and string content")
        out.append({"role": t["role"], "content": t["content"].strip()})
    return out


BUILDERS = {"chat": _turns_from_chat}
KNOB_KEYS = ("asker", "pack", "style", "topic", "n_user_turns", "directness", "input_language")


def build_record(draft, obj, ctx, model_id, prompt_hash, refs):
    turns = BUILDERS[draft["shape"]](obj, draft)
    cat = ctx.cats[draft["category"]]
    rid = "gen-" + draft["draft_id"]
    note = obj.get("reviewer_note")
    return {
        "id": rid,
        "task": draft["task"],
        "category": draft["category"],
        "audience": draft["audience"],
        "language": "az",
        "input_language": "az" if draft["input_language"].startswith("az") else draft["input_language"],
        "system_prompt": draft["system_prompt"],
        "source": SOURCE_DRAFT,
        "license": "simart-internal",
        "split": split_for(rid),
        "review": {"status": "pending", "reviewer": None, "date": None},
        "facts": refs if draft["task"] == "app_help" else [],
        "safety": list(cat.get("safety_tags", [])),
        "notes": note.strip() if isinstance(note, str) and note.strip() else None,
        "gen": {
            "model": model_id,
            "spec_version": ctx.common["spec_version"],
            "draft_id": draft["draft_id"],
            "seed": draft["seed"],
            "prompt_sha": prompt_hash,
            "knobs": {k: draft[k] for k in KNOB_KEYS if k in draft},
        },
        "auto_flags": [],
        "messages": [{"role": "system", "content": ctx.system_prompt_text(draft)}] + turns,
    }


FACT_CHECK_FLAG = "needs_fact_check"


def spec_flags(draft, ctx):
    """Review flags a category's spec asks for: "review_flags" on every draft of the category,
    "fact_check_topics" only on drafts with one of those topics (general-knowledge facts to verify)."""
    cat = ctx.cats[draft["category"]]
    flags = list(cat.get("review_flags", []))
    if draft.get("topic") in cat.get("fact_check_topics", []) and FACT_CHECK_FLAG not in flags:
        flags.append(FACT_CHECK_FLAG)
    return flags


def validate(rec, ctx):
    """Returns (errors, warnings) using the shared validator."""
    v = validator()
    errs = v.check_record(rec, ctx.system_prompts, ctx.age_bands)
    lerrs, warns = v.check_language(rec)
    errs = errs + lerrs + v.check_user_turns(rec) + v.check_provenance(rec)
    n_user = sum(1 for m in rec["messages"] if m["role"] == "user")
    want = (rec["gen"]["knobs"].get("n_user_turns") or 1)
    if n_user != want:
        warns.append(f"{n_user} user turns, asked for {want}")
    return errs, warns


# ------------------------------------------------------------------ hallucination guard (app_help)
ROUTE_RE = re.compile(r"(?<![\w/.:])/[A-Za-zƏəİıÖöÜüĞğŞşÇç][^\s\"'«»“”„`,;()\[\]]*")
LABEL_RE = re.compile(r"[\"“„«]([^\"“”„«»\n]{2,60})[\"”»]")


CLOCK_RE = re.compile(r"\b\d{1,2}:\d{2}:\d{2}\b")
SHORT_CLOCK_RE = re.compile(r"\b\d{1,2}:\d{2}\b")


def _norm(text):
    """Case-folded, whitespace collapsed (fact sheets wrap UI texts across lines)."""
    return re.sub(r"\s+", " ", text.casefold())


class FactGuard:
    def __init__(self):
        self.corpus = knowledge_corpus()
        self.folded = _norm(self.corpus)

    def _known_label(self, label):
        """A quoted label is known if a fact sheet has it, also with a live time written as the
        sheet's pattern ("Başlamağa 02:15:30" for "Başlamağa HH:MM:SS")."""
        cands = {label, CLOCK_RE.sub("HH:MM:SS", label), SHORT_CLOCK_RE.sub("MM:SS", CLOCK_RE.sub("HH:MM:SS", label))}
        return any(_norm(c) in self.folded for c in cands)

    def check(self, rec):
        if rec["task"] != "app_help":
            return []
        flags = []
        for m in rec["messages"]:
            if m["role"] != "assistant":
                continue
            for route in ROUTE_RE.findall(m["content"]):
                route = route.rstrip(".!?:")
                if route and route not in self.corpus:
                    flags.append(f"unknown route {route}")
            for label in LABEL_RE.findall(m["content"]):
                label = label.strip().rstrip(".!?")
                if label and not self._known_label(label):
                    flags.append(f"label not in fact sheets: \"{label}\"")
        return sorted(set(flags))


# ------------------------------------------------------------------ dedup
WORD_RE = re.compile(r"\w+")


def _shingles(text, n=3):
    words = WORD_RE.findall(text.casefold())
    if len(words) < n:
        return {" ".join(words)}
    return {" ".join(words[i:i + n]) for i in range(len(words) - n + 1)}


def _dialogue(rec):
    return "\n".join(m["content"] for m in rec["messages"][1:])


def _first_user(rec):
    return " ".join(WORD_RE.findall(rec["messages"][1]["content"].casefold()))


def dedup(records, threshold=0.6):
    """Keeps the first of near-duplicates (word-3-gram Jaccard >= threshold, or the
    same first user message for the same audience) within each category."""
    kept, dropped = [], []
    by_cat = collections.defaultdict(list)
    for rec in records:
        sh = _shingles(_dialogue(rec))
        key = (rec["audience"], _first_user(rec))
        dup_of = None
        for other_id, other_sh, other_key in by_cat[rec["category"]]:
            if key == other_key:
                dup_of = other_id
                break
            inter = len(sh & other_sh)
            if inter and inter / len(sh | other_sh) >= threshold:
                dup_of = other_id
                break
        if dup_of:
            dropped.append((rec, f"near-duplicate of {dup_of}"))
        else:
            by_cat[rec["category"]].append((rec["id"], sh, key))
            kept.append(rec)
    return kept, dropped


# ------------------------------------------------------------------ whole file
def postprocess(raw_rows, drafts_by_id, ctx, model_id, tasks=None):
    """raw_rows: dicts with draft_id, raw, prompt_sha. Returns (drafts, rejected, summary).
    tasks: only these tasks count towards the targets in the summary (None = all)."""
    from .prompts import build_messages, prompt_sha
    guard = FactGuard()
    good, rejected = [], []
    reasons = collections.Counter()
    hit_limit = 0   # outputs that used their whole max_new_tokens (finish_reason "length")
    for row in raw_rows:
        if not isinstance(row, dict) or not isinstance(row.get("draft_id"), str):
            rejected.append({"draft_id": None, "reasons": ["raw row without a draft_id"], "raw": str(row)[:500]})
            reasons["raw row without a draft_id"] += 1
            continue
        draft = drafts_by_id.get(row["draft_id"])
        if draft is None:
            rejected.append({"draft_id": row["draft_id"], "reasons": ["not in the current plan (specs changed?)"],
                             "raw": row.get("raw")})
            reasons["not in plan"] += 1
            continue
        if str(row.get("raw", "")).startswith("__SKIPPED_PROMPT_TOO_LONG__"):
            rejected.append({"draft_id": row["draft_id"], "reasons": [row["raw"][2:].lower().replace("_", " ").strip()]})
            reasons["prompt too long for max_model_len"] += 1
            continue
        if isinstance(row.get("n_tokens"), int) and row["n_tokens"] >= draft["max_new_tokens"]:
            hit_limit += 1
        msgs, refs = build_messages(draft, ctx)
        psha = row.get("prompt_sha") or prompt_sha(msgs)
        try:
            obj = extract_json(row.get("raw", ""))
            rec = build_record(draft, obj, ctx, row.get("model") or model_id, psha, refs)
        except Exception as e:  # any malformed output is a reject, never a crash of an 11-hour run
            kind = "parse" if isinstance(e, ValueError) else f"parse ({type(e).__name__})"
            if isinstance(row.get("n_tokens"), int) and row["n_tokens"] >= draft["max_new_tokens"]:
                kind += " at the token limit"
            rejected.append({"draft_id": row["draft_id"], "reasons": [f"{kind}: {e}"], "raw": row.get("raw")})
            reasons[f"{kind}: " + str(e).split(":")[0]] += 1
            continue
        try:
            errs, warns = validate(rec, ctx)
            flags = guard.check(rec) if not errs else []
        except Exception as e:
            errs, warns, flags = [f"validator error ({type(e).__name__}: {e})"], [], []
        if errs:
            rejected.append({"draft_id": row["draft_id"], "reasons": errs, "record": rec})
            for e in errs:
                reasons[re.sub(r"^turn \d+: ", "", e)[:60]] += 1
            continue
        rec["auto_flags"] = warns + flags + spec_flags(draft, ctx)
        good.append(rec)
    kept, dups = dedup(good)
    for rec, why in dups:
        rejected.append({"draft_id": rec["gen"]["draft_id"], "reasons": [why], "record": rec})
        reasons["near-duplicate"] += 1
    by_cat = collections.Counter(r["category"] for r in kept)
    targets = {cid: c["target"] for cid, c in ctx.cats.items() if not tasks or c["task"] in tasks}
    summary = {
        "model": model_id,
        "raw_outputs": len(raw_rows),
        "kept": len(kept),
        "rejected": len(rejected),
        "flagged_for_reviewer": sum(1 for r in kept if r["auto_flags"]),
        "reject_reasons": dict(reasons.most_common()),
        "hit_token_limit": hit_limit,
        "by_category": {cid: {"kept": by_cat.get(cid, 0), "target": t} for cid, t in sorted(targets.items())},
        "short_of_target": {cid: t - by_cat.get(cid, 0) for cid, t in sorted(targets.items()) if by_cat.get(cid, 0) < t},
    }
    return kept, rejected, summary


def recheck(records, drafts_by_id, ctx, tasks=None, soft=()):
    """Runs the current checks again over drafts that already passed an earlier post-processing (no generation).
    Returns (kept, rejected, summary) like postprocess; the input records are not changed.
    soft: check kinds ("term", "spelling") that become reviewer flags instead of rejects for this batch only."""
    v = validator()
    saved = set(v.SOFT_CHECKS)
    v.SOFT_CHECKS.clear()
    v.SOFT_CHECKS.update(soft)
    try:
        return _recheck(records, drafts_by_id, ctx, tasks, soft)
    finally:
        v.SOFT_CHECKS.clear()
        v.SOFT_CHECKS.update(saved)


def _recheck(records, drafts_by_id, ctx, tasks, soft):
    guard = FactGuard()
    kept, rejected = [], []
    reasons = collections.Counter()
    for rec in records:
        rec = json.loads(json.dumps(rec))   # a copy: the earlier output stays as it was
        try:
            errs, warns = validate(rec, ctx)
            flags = guard.check(rec) if not errs else []
        except Exception as e:  # noqa: BLE001
            errs, warns, flags = [f"validator error ({type(e).__name__}: {e})"], [], []
        if errs:
            rejected.append({"draft_id": rec["gen"]["draft_id"], "reasons": errs, "record": rec})
            for e in errs:
                reasons[re.sub(r"^turn \d+: ", "", e)[:60]] += 1
            continue
        draft = drafts_by_id.get(rec["gen"]["draft_id"])
        rec["auto_flags"] = warns + flags + (spec_flags(draft, ctx) if draft else [])
        kept.append(rec)
    by_cat = collections.Counter(r["category"] for r in kept)
    targets = {cid: c["target"] for cid, c in ctx.cats.items() if not tasks or c["task"] in tasks}
    summary = {
        "input_records": len(records), "kept": len(kept), "rejected": len(rejected), "soft_checks": sorted(soft),
        "flagged_for_reviewer": sum(1 for r in kept if r["auto_flags"]),
        "reject_reasons": dict(reasons.most_common()),
        "by_category": {cid: {"kept": by_cat.get(cid, 0), "target": t} for cid, t in sorted(targets.items())},
        "short_of_target": {cid: t - by_cat.get(cid, 0) for cid, t in sorted(targets.items()) if by_cat.get(cid, 0) < t},
    }
    return kept, rejected, summary
