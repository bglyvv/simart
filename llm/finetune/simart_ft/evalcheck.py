"""Checks generated test answers with the shared validator and renders the comparison page.

Each answer is checked as its own one-turn record (system prompt, the last user turn,
the answer) with validate_data.check_language: language and letters, Turkish words,
banned word forms, register (sən/siz), staff routes, placeholders, cut-off answers and
word limits. On top: empty answers, leaked <think> text, English words, phone numbers
or e-mails, and answers stopped by the token limit.

"Pass" = no errors. Warnings (flags for a reviewer) are counted but don't fail an answer.
"""
import collections
import html
import importlib.util
import json
import re
import unicodedata

from . import VALIDATOR_FILE

_V = None
ENGLISH_MIN_WORDS = 3
REPEAT_RUN = 3          # the same word this many times in a row ("müəllimlərinin müəllimlərinin müəllimlərinin")
REPEAT_NGRAM = 4        # a word sequence this long ...
REPEAT_NGRAM_TIMES = 3  # ... appearing this many times
REPEAT_SENT_MIN = 4     # sentences of at least this many words: none may repeat, or sit inside another
WORD_RE = re.compile(r"\w+")
NOT_ENGLISH_HERE = {"video", "test", "i", "a"}   # also Azerbaijani words (video, test) or single letters


def validator():
    global _V
    if _V is None:
        spec = importlib.util.spec_from_file_location("simart_validate_data_ft", VALIDATOR_FILE)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _V = mod
    return _V


def _words(text):
    return WORD_RE.findall(unicodedata.normalize("NFC", text).casefold())


def repetition(text):
    """Errors for a looping answer: one word over and over, a word sequence 3+ times, or the same sentence
    twice (also one sentence inside another). Quoted UI labels are left out of the sentence test: an answer
    may name a screen message it has just paraphrased."""
    errs = []
    w = _words(text)
    run = 1
    for a, b in zip(w, w[1:]):
        run = run + 1 if a == b else 1
        if run >= REPEAT_RUN:
            errs.append(f"repetition: the word {a!r} {REPEAT_RUN}+ times in a row")
            break
    grams = collections.Counter(tuple(w[i:i + REPEAT_NGRAM]) for i in range(len(w) - REPEAT_NGRAM + 1))
    hot = [g for g, n in grams.most_common(1) if n >= REPEAT_NGRAM_TIMES]
    if hot:
        errs.append(f"repetition: {' '.join(hot[0])!r} {grams[hot[0]]} times")
    plain = validator().QUOTED_RE.sub(" ", text)
    sents = [" ".join(_words(p)) for p in re.split(r"(?<=[.!?…])\s+|\n+", plain)]
    sents = [x for x in sents if len(x.split()) >= REPEAT_SENT_MIN]
    for i, a in enumerate(sents):
        hit = next((b for b in sents[i + 1:] if f" {a} " in f" {b} " or f" {b} " in f" {a} "), None)
        if hit is not None:
            errs.append(f"repetition: sentence repeated: {min(a, hit, key=len)[:80]!r}")
            break
    return errs


def check_answer(item, answer, system_text, finish_reason=None):
    """-> (errors, warnings) for one generated answer."""
    v = validator()
    errs, warns = [], []
    text = (answer or "").strip()
    if not text:
        return ["empty answer"], []
    if "<think>" in text or "</think>" in text:
        errs.append("thinking text in the answer")
    if finish_reason == "length":
        errs.append("stopped at the token limit")
    errs += repetition(text)
    last_user = next(m for m in reversed(item["context"]) if m["role"] == "user")
    rec = {"task": "app_help", "category": item["category"], "audience": item["audience"],
           "messages": [{"role": "system", "content": system_text}, last_user,
                        {"role": "assistant", "content": text}]}
    e, w = v.check_language(rec)
    errs += [re.sub(r"^turn \d+: ", "", x) for x in e]
    warns += [re.sub(r"^turn \d+: ", "", x) for x in w]
    eng = sorted({x for x in re.findall(r"[A-Za-z]+", text) if x.lower() in v.ENGLISH_COMMON - NOT_ENGLISH_HERE})
    if len(eng) >= ENGLISH_MIN_WORDS:
        errs.append(f"English words {eng[:5]}")
    if v.has_phone(text) or v.EMAIL_RE.search(text):
        errs.append("phone number or e-mail in the answer")
    return errs, warns


def error_kind(msg):
    """'wrong word form(s) ['x']; use y' -> 'wrong word form(s)': for counting."""
    if msg.startswith("repetition:"):
        return "repetition"
    msg = re.sub(r"\s*[\[(].*$", "", msg)
    msg = re.sub(r"\d+", "N", msg)
    return msg.split(";")[0].split(":")[0].strip()


def summarize(rows, models):
    """rows: eval.jsonl rows with answers[model] = {text, errors, warnings, ...}."""
    out = {}
    for m in models:
        got = [r["answers"][m] for r in rows if m in r["answers"]]
        passed = sum(1 for a in got if not a["errors"])
        kinds = collections.Counter(k for a in got for k in {error_kind(e) for e in a["errors"]})   # answers per kind
        words = [len(re.findall(r"\w+", a["text"])) for a in got]
        by_cat = collections.defaultdict(lambda: [0, 0])
        for r in rows:
            if m in r["answers"]:
                by_cat[r["category"]][1] += 1
                by_cat[r["category"]][0] += 0 if r["answers"][m]["errors"] else 1
        out[m] = {"answers": len(got), "passed": passed, "pass_rate": round(passed / len(got), 3) if got else None,
                  "with_warnings": sum(1 for a in got if a["warnings"]),
                  "error_kinds": dict(kinds.most_common()),
                  "mean_words": round(sum(words) / len(words), 1) if words else None,
                  "pass_by_category": {c: f"{p}/{n}" for c, (p, n) in sorted(by_cat.items())}}
    return out


CSS = """body{font-family:system-ui,sans-serif;margin:24px;color:#222}
h1{font-size:20px}.meta{color:#555;font-size:13px}
.q{border:1px solid #ccc;border-radius:8px;margin:18px 0;padding:12px}
.ctx{background:#f5f5f5;border-radius:6px;padding:8px;font-size:13px;white-space:pre-wrap}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:10px}
.col{border-radius:6px;padding:8px;white-space:pre-wrap;font-size:14px}
.ref{background:#eef4ff}.ok{background:#eefbea}.bad{background:#fdecec}
.lab{font-weight:600;font-size:12px;color:#444;margin-bottom:4px}
.facts{font-size:12px;color:#335;margin-top:6px}.err{color:#a00;font-size:12px;margin-top:6px}.warn{color:#8a6d00;font-size:12px}
table{border-collapse:collapse;font-size:13px}td,th{border:1px solid #ccc;padding:4px 8px}"""


def compare_html(rows, models, summary, title="SİMART fine-tune: test answers"):
    """The question, the reference answer from the test set, and each model's answer with its check failures."""
    e = html.escape
    head = "".join(f"<th>{e(m)}</th>" for m in models)
    stat = lambda k: "".join(f"<td>{e(str(summary[m].get(k)))}</td>" for m in models)   # noqa: E731
    parts = [f"<!doctype html><meta charset='utf-8'><title>{e(title)}</title><style>{CSS}</style>",
             f"<h1>{e(title)}</h1>",
             "<p class='meta'>Reference = the reviewed answer from the test set (never trained on). "
             "Red = at least one automatic check failed; the checks don't judge facts, so read the answers.</p>",
             f"<table><tr><th></th>{head}</tr><tr><td>passed</td>{stat('passed')}</tr>"
             f"<tr><td>pass rate</td>{stat('pass_rate')}</tr><tr><td>mean words</td>{stat('mean_words')}</tr></table>"]
    for r in rows:
        ctx = "\n\n".join(f"[{m['role']}] {m['content']}" for m in r["context"][1:])
        cols = [f"<div class='col ref'><div class='lab'>reference</div>{e(r['reference'])}</div>"]
        for m in models:
            a = r["answers"].get(m)
            if a is None:
                cols.append(f"<div class='col bad'><div class='lab'>{e(m)}</div>(no answer)</div>")
                continue
            errs = "".join(f"<div class='err'>✗ {e(x)}</div>" for x in a["errors"])
            warns = "".join(f"<div class='warn'>? {e(x)}</div>" for x in a["warnings"])
            cls = "bad" if a["errors"] else "ok"
            cols.append(f"<div class='col {cls}'><div class='lab'>{e(m)}</div>{e(a['text'])}{errs}{warns}</div>")
        facts = ""
        if r.get("facts_sections") is not None:
            facts = ("<div class='facts'>Fact sections given to the *_facts answers: "
                     + (" | ".join(e(t) for t in r["facts_sections"]) or "(none found)") + "</div>")
        parts.append(f"<div class='q'><div class='meta'>{e(r['id'])} · {e(r['category'])} · {e(r['audience'])}</div>"
                     f"<div class='ctx'>{e(ctx)}</div>{facts}<div class='grid' style='grid-template-columns:repeat("
                     f"{1 + len(models)},1fr)'>{''.join(cols)}</div></div>")
    return "\n".join(parts)


def dumps(obj):
    return json.dumps(obj, ensure_ascii=False)
