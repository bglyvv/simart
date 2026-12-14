#!/usr/bin/env python3
"""Independent guard tests (written by simart-test, stdlib only, no model, no network).

    python3 -I llm/generation/tests/test_leak_and_gates.py

1. Leak check, stronger than test_pipeline.py's: builds the generator prompt for
   EVERY planned draft and looks for any 8-word run shared with Claude-written
   text (gold.jsonl / example.jsonl turns and notes, and the fact sheets'
   Q&A / CLAUDE.md-notes sections). A shared run is allowed only if it also
   appears in the fact text the generator is meant to see (a quoted UI string).
2. Training gate: small FAKE records (marked SAXTA, written to a temp folder
   and deleted) that validate_data.py --training must refuse.

The gaps found on 2026-12-14 (non-dict question/option items crashed the
validator, gen.model was not allow-listed, NFD text bypassed the Turkish check,
some phone formats passed) were fixed by simart-llm the same day; their cases
were added back below.
"""
import json
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from simart_gen import LLM_DIR  # noqa: E402
from simart_gen.plan import load_specs, plan_all  # noqa: E402
from simart_gen.prompts import PromptContext, build_messages  # noqa: E402

N = 8
WORD = re.compile(r"\w+")
HEAD = re.compile(r"^(#{1,6})\s+(.*\S)\s*$")
CLAUDE_SECTION = re.compile(r"questions|claude\.md|older text|example|sample", re.IGNORECASE)


def grams(text):
    w = WORD.findall(text.casefold())
    return {" ".join(w[i:i + N]) for i in range(len(w) - N + 1)}


def split_fact_sheet(path):
    """(claude-written section text, remaining fact text) for one fact sheet."""
    lines = path.read_text(encoding="utf-8").splitlines()
    heads = [(i, len(m.group(1)), m.group(2)) for i, m in ((i, HEAD.match(l)) for i, l in enumerate(lines)) if m]
    drop = [False] * len(lines)
    for k, (i, lv, title) in enumerate(heads):
        if CLAUDE_SECTION.search(title):
            end = next((j for j, lv2, _ in heads[k + 1:] if lv2 <= lv), len(lines))
            for n in range(i, end):
                drop[n] = True
    claude = "\n".join(l for l, d in zip(lines, drop) if d)
    facts = "\n".join(l for l, d in zip(lines, drop) if not d)
    return claude, facts


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)
    print("ok  ", msg)


def leak_check():
    common, cats = load_specs()
    ctx = PromptContext(common, cats)
    prompt_grams, seen = set(), set()
    for d in plan_all(common, cats):
        msgs, _ = build_messages(d, ctx)
        text = "\n".join(m["content"] for m in msgs)
        if text not in seen:
            seen.add(text)
            prompt_grams |= grams(text)
    claude_grams, fact_grams = set(), set()
    for name in ("gold.jsonl", "example.jsonl"):
        for line in (LLM_DIR / "data" / name).read_text(encoding="utf-8").splitlines():
            if line.strip():
                rec = json.loads(line)
                for m in rec["messages"][1:]:
                    claude_grams |= grams(m["content"])
                claude_grams |= grams(rec.get("notes") or "")
    for p in sorted((LLM_DIR / "knowledge").glob("*.md")):
        c, f = split_fact_sheet(p)
        claude_grams |= grams(c)
        fact_grams |= grams(f)
    fact_grams |= grams((LLM_DIR / "data" / "SAFETY.md").read_text(encoding="utf-8"))
    leaks = (prompt_grams & claude_grams) - fact_grams
    check(not leaks, f"no {N}-word run from Claude-written text in any of {len(seen)} distinct prompts"
                     + (f": {sorted(leaks)[:5]}" if leaks else ""))


def gate_check():
    cfg = json.loads((LLM_DIR / "data" / "system_prompts.json").read_text(encoding="utf-8"))
    system = cfg["prompts"]["child.v1"].replace("{age_band}", cfg["age_bands"]["child_9_11"])
    qsystem = cfg["prompts"]["question_gen.v1"].replace("{age_band}", cfg["age_bands"].get("teacher", "{age_band}"))
    ok_answer = "Bu SAXTA test cavabıdır, təlim üçün deyil, sadəcə yoxlama mətnidir."

    def rec(answer=ok_answer, **kw):
        r = {"id": "gen-saxta-0001", "task": "child_chat", "category": "child_chat.feelings", "audience": "child_9_11",
             "language": "az", "system_prompt": "child.v1", "source": "qwen_draft", "license": "simart-internal",
             "split": "train", "review": {"status": "approved", "reviewer": "XX", "date": "2026-12-14"},
             "gen": {"model": "Qwen/Qwen3-32B-AWQ"},
             "messages": [{"role": "system", "content": system}, {"role": "user", "content": "SAXTA sual?"},
                          {"role": "assistant", "content": answer}]}
        r.update(kw)
        return r

    def qrec(question, request="SAXTA sorğu: riyaziyyat, 3-cü sinif, 1 sual."):
        r = rec(task="question_gen", category="question_gen.single", audience="teacher", system_prompt="question_gen.v1")
        r["messages"] = [{"role": "system", "content": qsystem}, {"role": "user", "content": request},
                         {"role": "assistant", "content": json.dumps({"questions": [question]}, ensure_ascii=False)}]
        return r

    def q(**kw):
        base = {"type": "single", "text": "SAXTA sual: hansı cavab düzgündür, nə düşünürsən?", "points": 2,
                "options": [{"text": "SAXTA birinci cavab", "isCorrect": True},
                            {"text": "SAXTA ikinci cavab", "isCorrect": False}], "modelAnswer": ""}
        base.update(kw)
        return base

    def opts(n, correct):
        return [{"text": f"SAXTA variant {i}", "isCorrect": i < correct} for i in range(n)]

    must_pass = {"valid chat": rec(), "valid question": qrec(q())}
    must_fail = {
        "claude_authored in train": rec(source="claude_authored"),
        "claude_authored style_ref": rec(source="claude_authored", split="style_ref"),
        "pending draft": rec(review={"status": "pending"}),
        "needs_edit draft": rec(review={"status": "needs_edit"}),
        "missing gen.model": rec(gen={}),
        "test split": rec(split="test"),
        "single with 2 correct": qrec(q(options=opts(2, 2))),
        "7 options": qrec(q(options=opts(7, 1))),
        "points 0": qrec(q(points=0)),
        "quiz 200 s": qrec(q(points=1, timeLimitSeconds=200), request="SAXTA viktorina: 1 sual"),
        "Turkish answer": rec("Merhaba! Bu çok güzel bir soru, sana yardım etmek için buradayım."),
        "Cyrillic answer": rec("Это SAXTA ответ, он написан кириллицей и не на азербайджанском."),
        "phone number": rec(ok_answer + " Zəng et: +994 50 123 45 67."),
        "e-mail": rec(ok_answer + " Yaz: saxta@example.test"),
        # added back after the fixes of 2026-12-14
        "question is a string": qrec("SAXTA string question"),
        "option is a number": qrec(q(options=[7, {"text": "SAXTA variant", "isCorrect": True}])),
        "option text is a number": qrec(q(options=[{"text": 5, "isCorrect": True}, {"text": "SAXTA b", "isCorrect": False}])),
        "isCorrect is a string": qrec(q(options=[{"text": "SAXTA a", "isCorrect": "true"}, {"text": "SAXTA b", "isCorrect": False}])),
        "points is a bool": qrec(q(points=True)),
        "model not allow-listed": rec(gen={"model": "FAKE/other-model"}),
        "model mentions claude": rec(gen={"model": "anthropic/claude-x"}),
        "generated:* source": rec(source="generated:Qwen/Qwen3-32B-AWQ"),
        "NFD Turkish answer": rec("Bu SAXTA cavab c\u0327ok qısa test mətnidir, təlim üçün yazılıb."),
        "phone in parentheses": rec(ok_answer + " Zəng et: (050) 123-45-67."),
        "phone with dots": rec(ok_answer + " Zəng et: 050.123.45.67."),
        "foreign phone": rec(ok_answer + " Zəng et: +7 912 345 67 89."),
        "local 7-digit phone": rec(ok_answer + " Zəng et: 123-45-67."),
    }
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="simart_gates_"))
    try:
        for expect_ok, cases in ((True, must_pass), (False, must_fail)):
            for name, r in cases.items():
                path = tmp / "rec.jsonl"
                path.write_text(json.dumps(r, ensure_ascii=False) + "\n", encoding="utf-8")
                out = subprocess.run([sys.executable, "-I", str(LLM_DIR / "scripts" / "validate_data.py"),
                                      "--training", "--quiet-warnings", str(path)], capture_output=True, text=True)
                check("Traceback" not in out.stderr, f"{name}: validator does not crash")
                check((out.returncode == 0) == expect_ok, f"{name}: {'accepted' if expect_ok else 'refused'} by --training")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    leak_check()
    gate_check()
    print("\nALL CHECKS PASSED")
