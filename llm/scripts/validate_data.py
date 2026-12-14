#!/usr/bin/env python3
"""Checks SİMART training JSONL files against llm/data/SCHEMA.md.

Usage (from the repo root):
    python3 -I llm/scripts/validate_data.py llm/data/gold.jsonl [more.jsonl ...]
    python3 -I llm/scripts/validate_data.py --training train.jsonl   # a file about to be trained on

Standard library only. Exits 1 if any record has an error.
What it checks:
  - required fields and allowed values (task, audience, split, source, ...)
  - unique ids across all given files
  - messages: one system message first, equal to the canonical prompt in
    llm/data/system_prompts.json (age band filled in), then user/assistant
    turns alternating, ending with an assistant turn
  - question_gen answers: valid JSON obeying the exam module's own rules
    (backend/internal/exam/model.go: types, 2–6 options, correct-option
    counts, points 1–100, quiz 5–120 s and no open questions, length caps)
  - grade_suggest answers: valid JSON, 0 <= suggestedPoints <= maxPoints in
    0.5 steps, maxPoints matches the prompt, enums for confidence/flag
  - a light personal-data check: no phone numbers or e-mail addresses in
    assistant turns
  - language: assistant text must be Azerbaijani in Latin script (no
    Cyrillic, no Turkish-only words, the letter "ə" present in any longer
    answer); answer length per age band (warning above the band's limit,
    error above 1.5x)
  - provenance: claude_authored records may only be in split "style_ref"
    (never train/val/test); qwen_draft records carry gen.model
  - with --training: only approved or edited records, and nothing
    claude_authored or style_ref

Warnings are printed but don't change the exit code.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parents[2]
PROMPTS_FILE = ROOT / "llm/data/system_prompts.json"

TASKS = {"app_help", "homework_hint", "child_chat", "safety", "question_gen", "grade_suggest"}
AUDIENCES = {"child_6_8", "child_9_11", "child_12_14", "parent", "teacher", "admin"}
SPLITS = {"train", "val", "test", "safety_eval", "style_ref"}
TRAINABLE_SPLITS = {"train", "val"}
SOURCE_RE = re.compile(
    r"^(handwritten|claude_authored|qwen_draft|qwen_draft\+human_edit"
    r"|generated:[\w.\-/]+|public:[\w.\-/]+|translated:[\w.\-/]+)$")
# pending: a qwen_draft waiting for the native-speaker review.
# edited: the reviewer corrected it (source becomes qwen_draft+human_edit).
REVIEW_STATUS = {"unreviewed", "pending", "approved", "edited", "rejected", "needs_edit"}
TRAINABLE_REVIEW = {"approved", "edited"}

# Language checks for assistant text (Azerbaijani, Latin script).
CYRILLIC_RE = re.compile(r"[Ѐ-ӿ]")
# Words that are Turkish (or Turkish spellings) and never correct Azerbaijani.
# Kept conservative on purpose: each one has a different Azerbaijani form.
TURKISH_WORDS = {
    "değil": "deyil", "için": "üçün", "çok": "çox", "nasıl": "necə",
    "lütfen": "zəhmət olmasa", "merhaba": "salam", "evet": "bəli",
    "hayır": "xeyr", "şimdi": "indi", "çocuk": "uşaq", "çocuklar": "uşaqlar",
    "teşekkürler": "təşəkkürlər", "teşekkür": "təşəkkür", "tamam mı": "oldumu",
    "istiyorum": "istəyirəm", "biliyorum": "bilirəm", "yapmak": "etmək",
    "yapabilirsin": "edə bilərsən", "arkadaş": "dost", "arkadaşın": "dostun",
    "kardeş": "qardaş/bacı", "anne": "ana", "öğretmen": "müəllim",
    "öğretmenin": "müəllimin", "ödev": "tapşırıq", "değerli": "dəyərli",
    "güzel": "gözəl", "şey mi": "şeymi", "sadece": "sadəcə",
    "herkes": "hər kəs",
}
TURKISH_RE = re.compile(r"(?<![\w])(" + "|".join(re.escape(w) for w in sorted(TURKISH_WORDS, key=len, reverse=True)) + r")(?![\w])", re.IGNORECASE)
# Rough word limits per audience (SAFETY.md section 1). Warning above, error above 1.5x.
WORD_LIMITS = {"child_6_8": 60, "child_9_11": 120, "child_12_14": 200,
               "parent": 220, "teacher": 260, "admin": 260}
STORY_CATEGORIES = ("child_chat.story",)
JSON_TASKS = {"question_gen", "grade_suggest"}

# Mirrors backend/internal/exam/model.go (keep in sync).
MAX_QUESTIONS, MIN_OPTIONS, MAX_OPTIONS, MAX_POINTS = 100, 2, 6, 100
MIN_QUIZ_S, MAX_QUIZ_S = 5, 120
MAX_TEXT, MAX_OPTION = 2000, 300

# Phone numbers: the Azerbaijani formats, a 7-digit local "123-45-67", and any run of
# 9+ digits joined by spaces, dots, dashes or parentheses (foreign numbers, "(050) 123.45.67").
PHONE_RE = re.compile(r"(\+?994[\s.-]?\(?\d{2}\)?|\b0\d{2}|\(0\d{2}\))[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}\b"
                      r"|\b\d{3}-\d{2}-\d{2}\b")
PHONE_RUN_RE = re.compile(r"\+?\(?\d[\d\s().\-]{6,}\d")


def has_phone(text):
    if PHONE_RE.search(text):
        return True
    return any(len(re.sub(r"\D", "", m)) >= 9 for m in PHONE_RUN_RE.findall(text))
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def _is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def check_questions(ans, user_text):
    """Every value is type-checked first: generator output can be any JSON."""
    errs = []
    try:
        obj = json.loads(ans)
    except (json.JSONDecodeError, TypeError) as e:
        return [f"question_gen answer is not JSON: {e}"]
    if not isinstance(obj, dict) or not isinstance(obj.get("questions"), list):
        return ["question_gen answer needs a 'questions' list"]
    if set(obj) - {"questions", "note"}:
        errs.append(f"unexpected keys {sorted(set(obj) - {'questions', 'note'})}")
    if "note" in obj and not isinstance(obj["note"], str):
        errs.append("note must be a string")
    qs = obj["questions"]
    is_quiz = "viktorina" in user_text.lower()
    if not qs and not obj.get("note"):
        errs.append("empty questions list needs a note")
    if len(qs) > MAX_QUESTIONS:
        errs.append("more than 100 questions")
    for n, q in enumerate(qs, 1):
        p = f"question {n}: "
        if not isinstance(q, dict):
            errs.append(p + f"must be an object, not {type(q).__name__}")
            continue
        t = q.get("type")
        if t not in ("single", "multiple", "open"):
            errs.append(p + f"bad type {t!r}")
            continue
        text = q.get("text", "")
        if not isinstance(text, str) or not text or len(text) > MAX_TEXT:
            errs.append(p + "text missing, not a string or too long")
        opts = q.get("options", [])
        if not isinstance(opts, list):
            errs.append(p + "options must be a list")
            opts = []
        model_answer = q.get("modelAnswer", "")
        if not isinstance(model_answer, str):
            errs.append(p + "modelAnswer must be a string")
            model_answer = ""
        if is_quiz:
            if t == "open":
                errs.append(p + "open question in a quiz")
            s = q.get("timeLimitSeconds")
            if not _is_int(s) or not MIN_QUIZ_S <= s <= MAX_QUIZ_S:
                errs.append(p + "quiz needs timeLimitSeconds 5–120")
            if not _is_int(q.get("points")) or q.get("points") != 1:
                errs.append(p + "quiz points must be 1")
        else:
            pts = q.get("points")
            if not _is_int(pts) or not 1 <= pts <= MAX_POINTS:
                errs.append(p + "exam points must be an integer 1–100")
            if "timeLimitSeconds" in q:
                errs.append(p + "timeLimitSeconds is quiz-only")
        if len(model_answer) > MAX_TEXT:
            errs.append(p + "modelAnswer too long")
        if t == "open":
            if opts:
                errs.append(p + "open question must have no options")
            if not model_answer:
                errs.append(p + "open question should have a modelAnswer")
            continue
        if not MIN_OPTIONS <= len(opts) <= MAX_OPTIONS:
            errs.append(p + "needs 2–6 options")
        correct, texts = 0, []
        for o in opts:
            if not isinstance(o, dict):
                errs.append(p + f"option must be an object, not {type(o).__name__}")
                continue
            ot = o.get("text")
            if not isinstance(ot, str) or not ot or len(ot) > MAX_OPTION:
                errs.append(p + "option text missing, not a string or too long")
            else:
                texts.append(ot)
            ic = o.get("isCorrect")
            if not isinstance(ic, bool):
                errs.append(p + "isCorrect must be true or false")
            correct += ic is True
        if len(set(texts)) != len(texts):
            errs.append(p + "duplicate option texts")
        if t == "single" and correct != 1:
            errs.append(p + "single needs exactly one correct option")
        if t == "multiple" and correct < 1:
            errs.append(p + "multiple needs at least one correct option")
    return errs


def check_grade(ans, user_text):
    try:
        obj = json.loads(ans)
    except (json.JSONDecodeError, TypeError) as e:
        return [f"grade_suggest answer is not JSON: {e}"]
    if not isinstance(obj, dict):
        return ["grade_suggest answer must be a JSON object"]
    errs = []
    need = {"suggestedPoints", "maxPoints", "feedback", "reasoning", "confidence", "flag"}
    if set(obj) != need:
        errs.append(f"keys must be exactly {sorted(need)}")
    mx, sp = obj.get("maxPoints"), obj.get("suggestedPoints")
    m = re.search(r"maksimum (\d+) bal", user_text)
    if m and (not _is_num(mx) or mx != int(m.group(1))):
        errs.append("maxPoints differs from the prompt")
    if not _is_num(sp) or not _is_num(mx) or not 0 <= sp <= mx:
        errs.append("suggestedPoints must be a number within 0..maxPoints")
    elif (sp * 2) != int(sp * 2):
        errs.append("suggestedPoints must be a multiple of 0.5")
    if obj.get("confidence") not in ("low", "medium", "high"):
        errs.append("confidence must be low|medium|high")
    if obj.get("flag") not in (None, "concern"):
        errs.append("flag must be null or 'concern'")
    for k in ("feedback", "reasoning"):
        if not isinstance(obj.get(k), str) or not obj.get(k).strip():
            errs.append(f"{k} must be a non-empty string")
    return errs


def json_text(ans):
    """The human-language strings inside a JSON answer, joined."""
    try:
        obj = json.loads(ans)
    except (json.JSONDecodeError, TypeError):
        return ""
    out = []

    def walk(v, key=None):
        if isinstance(v, str) and key not in ("type", "confidence", "flag"):
            out.append(v)
        elif isinstance(v, dict):
            for k, x in v.items():
                walk(x, k)
        elif isinstance(v, list):
            for x in v:
                walk(x, key)
    walk(obj)
    return "\n".join(out)


def check_language(rec):
    """Returns (errors, warnings) for the assistant turns of a record."""
    errs, warns = [], []
    task = rec.get("task")
    limit = WORD_LIMITS.get(rec.get("audience"))
    if rec.get("category", "").startswith(STORY_CATEGORIES) and limit:
        limit *= 2
    for i, m in enumerate(rec.get("messages", [])[1:], 1):
        if m.get("role") != "assistant" or not isinstance(m.get("content"), str):
            continue
        text = json_text(m["content"]) if task in JSON_TASKS else m["content"]
        # NFC first: decomposed letters (c + U+0327 for "ç") would slip past the word list.
        text = unicodedata.normalize("NFC", text)
        if CYRILLIC_RE.search(text):
            errs.append(f"turn {i}: assistant text contains Cyrillic letters")
        hits = sorted({h.lower().replace("i\u0307", "i") for h in TURKISH_RE.findall(text)})
        hits = [h for h in hits if h in TURKISH_WORDS] or hits
        if hits:
            errs.append(f"turn {i}: Turkish word(s) {hits}; Azerbaijani: "
                        + ", ".join(TURKISH_WORDS.get(h, "?") for h in hits))
        words = re.findall(r"\w+", text)
        if len(words) >= 8 and "ə" not in text.lower():
            errs.append(f"turn {i}: no 'ə' in a {len(words)}-word answer (not Azerbaijani Latin?)")
        if task not in JSON_TASKS and limit:
            if len(words) > limit * 1.5:
                errs.append(f"turn {i}: {len(words)} words, far over the {limit}-word limit for {rec.get('audience')}")
            elif len(words) > limit:
                warns.append(f"turn {i}: {len(words)} words, over the {limit}-word limit for {rec.get('audience')}")
    return errs, warns


# Generators whose output may be trained on (Apache-2.0, checked 2026-12-14; see llm/README.md 3a).
ALLOWED_GENERATORS = {"Qwen/Qwen3-32B-AWQ", "Qwen/Qwen3-14B-AWQ", "Qwen/Qwen3-14B"}


def turns_sha(messages):
    """Hash of the conversation without the system prompt (used to spot 'edited' with no edit)."""
    body = [[m.get("role"), unicodedata.normalize("NFC", m.get("content") or "")] for m in messages[1:]]
    return hashlib.sha1(json.dumps(body, ensure_ascii=False).encode("utf-8")).hexdigest()


def _grams(text, n=8):
    w = re.findall(r"\w+", unicodedata.normalize("NFC", text).casefold())
    return {" ".join(w[i:i + n]) for i in range(len(w) - n + 1)}


_STYLE_REF_GRAMS = None


def style_ref_grams():
    """8-word runs of the Claude-written style references (gold.jsonl, example.jsonl)."""
    global _STYLE_REF_GRAMS
    if _STYLE_REF_GRAMS is None:
        g = set()
        for name in ("gold.jsonl", "example.jsonl"):
            path = ROOT / "llm/data" / name
            if not path.exists():
                continue
            for line in path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    for m in json.loads(line).get("messages", [])[1:]:
                        g |= _grams(m.get("content") or "")
        _STYLE_REF_GRAMS = g
    return _STYLE_REF_GRAMS


def check_provenance(rec, training=False):
    errs = []
    src, split = rec.get("source", ""), rec.get("split")
    if not isinstance(src, str):
        return ["source must be a string"]
    status = (rec.get("review") or {}).get("status")
    if src == "claude_authored" and split != "style_ref":
        errs.append("claude_authored records may only have split 'style_ref' (never train/val/test)")
    if src.startswith("qwen_draft") and not (rec.get("gen") or {}).get("model"):
        errs.append("qwen_draft records need gen.model (the exact generator repo id)")
    if src == "qwen_draft+human_edit" and status not in ("edited", "needs_edit"):
        errs.append("qwen_draft+human_edit needs review.status 'edited'")
    if training:
        if src == "claude_authored" or split == "style_ref":
            errs.append("not allowed in a training file (claude_authored / style_ref)")
        if status not in TRAINABLE_REVIEW:
            errs.append(f"review.status {status!r} is not trainable (needs approved or edited)")
        if split not in TRAINABLE_SPLITS:
            errs.append(f"split {split!r} must not be trained on")
        gen = rec.get("gen") or {}
        model = gen.get("model") if isinstance(gen, dict) else None
        if src.startswith("generated:"):
            errs.append("generated:* sources are not trainable (use qwen_draft with an allowed gen.model)")
        if "claude" in json.dumps([src, model, rec.get("license")]).lower():
            errs.append("source/model/license mentions Claude: not trainable")
        if src.startswith("qwen_draft") and model not in ALLOWED_GENERATORS:
            errs.append(f"gen.model {model!r} is not an allowed generator {sorted(ALLOWED_GENERATORS)}")
        if status == "edited":
            orig = gen.get("original_sha") if isinstance(gen, dict) else None
            if not orig:
                errs.append("edited record has no gen.original_sha (cannot prove it was edited)")
            elif orig == turns_sha(rec.get("messages") or []):
                errs.append("status 'edited' but the text equals the original draft")
        msgs = rec.get("messages") or []
        ref = style_ref_grams()
        for m in msgs[1:]:
            if isinstance(m, dict) and m.get("role") == "assistant" and _grams(m.get("content") or "") & ref:
                errs.append("assistant text shares an 8-word run with gold.jsonl/example.jsonl (Claude-written)")
                break
    return errs


def check_record(rec, prompts, bands):
    errs = []
    for f in ("id", "task", "category", "audience", "language", "source", "license", "split", "messages"):
        if not rec.get(f):
            errs.append(f"missing {f}")
    if errs:
        return errs
    for f in ("id", "task", "category", "audience", "language", "source", "split"):
        if not isinstance(rec[f], str):
            errs.append(f"{f} must be a string")
    msgs = rec["messages"]
    if not isinstance(msgs, list) or not all(isinstance(m, dict) for m in msgs):
        errs.append("messages must be a list of objects")
    if errs:
        return errs
    if rec["task"] not in TASKS:
        errs.append(f"bad task {rec['task']!r}")
    if not rec["category"].split(".")[0] in {"app_help", "homework", "child_chat", "safety", "question_gen", "grade"}:
        errs.append(f"category {rec['category']!r} has an unknown prefix")
    if rec["audience"] not in AUDIENCES:
        errs.append(f"bad audience {rec['audience']!r}")
    if rec["language"] != "az":
        errs.append("language (of the answers) must be 'az'")
    if rec["split"] not in SPLITS:
        errs.append(f"bad split {rec['split']!r}")
    if not SOURCE_RE.match(rec["source"]):
        errs.append(f"bad source {rec['source']!r}")
    review = rec.get("review") or {}
    if review.get("status") not in REVIEW_STATUS:
        errs.append("review.status missing or invalid")
    if rec["task"] == "app_help" and not rec.get("facts"):
        errs.append("app_help needs at least one entry in facts")

    msgs = rec["messages"]
    if msgs[0].get("role") != "system":
        errs.append("first message must be the system prompt")
    else:
        key = rec.get("system_prompt")
        if key not in prompts:
            errs.append(f"unknown system_prompt {key!r}")
        else:
            want = prompts[key].replace("{age_band}", bands.get(rec["audience"], "{age_band}"))
            if msgs[0]["content"] != want:
                errs.append("system message differs from the canonical prompt")
    turns = msgs[1:]
    if not turns or turns[-1].get("role") != "assistant":
        errs.append("must end with an assistant turn")
    for i, m in enumerate(turns):
        want_role = "user" if i % 2 == 0 else "assistant"
        if m.get("role") != want_role:
            errs.append(f"turn {i + 1} should be {want_role}")
            break
        if not isinstance(m.get("content"), str) or not m["content"].strip():
            errs.append(f"turn {i + 1} is empty")
        if m.get("role") == "assistant":
            if has_phone(m["content"]) or EMAIL_RE.search(m["content"]):
                errs.append(f"turn {i + 1}: assistant text contains a phone number or e-mail")
    if errs:
        return errs
    last_user = turns[-2]["content"] if len(turns) >= 2 else ""
    if rec["task"] == "question_gen":
        errs += check_questions(turns[-1]["content"], last_user)
    if rec["task"] == "grade_suggest":
        errs += check_grade(turns[-1]["content"], last_user)
    return errs


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check SİMART training JSONL files.")
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--training", action="store_true",
                    help="the file is about to be trained on: only approved/edited, no claude_authored")
    ap.add_argument("--quiet-warnings", action="store_true")
    args = ap.parse_args(argv)
    cfg = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
    prompts, bands = cfg["prompts"], cfg["age_bands"]
    seen, bad, total, nwarn = set(), 0, 0, 0
    counts = {}
    for path in args.paths:
        for ln, line in enumerate(pathlib.Path(path).read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            total += 1
            try:
                rec = json.loads(line)
            except json.JSONDecodeError as e:
                print(f"{path}:{ln}: not JSON: {e}")
                bad += 1
                continue
            try:
                if not isinstance(rec, dict):
                    raise TypeError("record is not a JSON object")
                errs = check_record(rec, prompts, bands)
                lerrs, warns = check_language(rec) if not errs else ([], [])
                errs += lerrs + check_provenance(rec, args.training)
            except Exception as e:  # never crash on malformed input: report it as an error
                errs, warns = [f"malformed record ({type(e).__name__}: {e})"], []
                rec = rec if isinstance(rec, dict) else {}
            rid = rec.get("id") if isinstance(rec.get("id"), str) else repr(rec.get("id"))
            if rid in seen:
                errs.append(f"duplicate id {rid}")
            seen.add(rid)
            if errs:
                bad += 1
                for e in errs:
                    print(f"{path}:{ln} ({rec.get('id')}): {e}")
            nwarn += len(warns)
            if not args.quiet_warnings:
                for w in warns:
                    print(f"{path}:{ln} ({rec.get('id')}): warning: {w}")
            task = rec.get("task") if isinstance(rec.get("task"), str) else "?"
            counts[task] = counts.get(task, 0) + 1
    print(f"{total} records, {bad} with errors, {nwarn} warnings. By task: {json.dumps(counts, ensure_ascii=False)}")
    return 1 if bad else 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    sys.exit(main())
