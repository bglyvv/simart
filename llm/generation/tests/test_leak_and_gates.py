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
were added back below. Later that day the user dropped the teacher/admin tools
(question_gen, grade_suggest): the question-object cases went with them, and
cases for the retired tasks/audiences, staff routes and copied placeholders
were added.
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
    left = set()
    for text in seen:
        left |= set(re.findall(r"<[^\W\d][\w ]{0,28}>|\{[^\W\d][\w ]{0,28}\}", text))
    check(not left, "no UI placeholder such as <sinif> or {Ad} left in the prompts (they are described in words)"
                    + (f": {sorted(left)[:5]}" if left else ""))
    leaks = (prompt_grams & claude_grams) - fact_grams
    check(not leaks, f"no {N}-word run from Claude-written text in any of {len(seen)} distinct prompts"
                     + (f": {sorted(leaks)[:5]}" if leaks else ""))


def flag_check():
    """Audit heuristics that only flag (the reviewer sees the reason): they warn, never reject."""
    sys.path.insert(0, str(LLM_DIR / "scripts"))
    import validate_data as v
    base = "Bu SAXTA test cavabıdır, təlim üçün deyil, sadəcə yoxlama mətnidir."
    cases = [("parent", "app_help.messages", base + " Siz orada yaza bilərsiz.", "colloquial 'siz' verb"),
             ("child_9_11", "app_help.messages", base + " Müəllimə səsli mesaj göndərə bilərsən.", "voice messages"),
             ("child_9_11", "app_help.videos_focus", base + " Videonu yarım izləsən də +3 XP alırsan.", "partial watching"),
             ("parent", "app_help.lessons", base + " Dərsi özünüz başladın.", "starting a lesson"),
             ("parent", "app_help.messages", base + " Müəllimə cavab yaza bilərsiniz.", "parent writing in chats"),
             ("child_9_11", "app_help.exam_results", base + " Balın 80%-dən çox olsa XP alırsan.", "percentage next to exam XP"),
             ("child_9_11", "app_help.quiz", base + " Canlı test başlayanda qoşul.", "canlı test")]
    for aud, cat, answer, want in cases:
        rec = {"task": "app_help", "category": cat, "audience": aud,
               "messages": [{"role": "system", "content": "x"}, {"role": "user", "content": "SAXTA?"},
                            {"role": "assistant", "content": answer}]}
        errs, warns = v.check_language(rec)
        check(any(want in w for w in warns) and not any(want in e for e in errs), f"flag (not reject): {want}")
    rec = {"task": "app_help", "category": "app_help.messages", "audience": "child_9_11",
           "messages": [{"role": "system", "content": "x"}, {"role": "user", "content": "SAXTA?"},
                        {"role": "assistant", "content": base + " Səsli mesaj göndərmək mümkün deyil."}]}
    check(not any("voice" in w for w in v.check_language(rec)[1]), "no voice-message flag when the answer says it's not possible")

    # recheck --soft term,spelling: the screen-name and lent checks flag instead of reject, for that batch only
    soft_rec = {"task": "app_help", "category": "app_help.profile", "audience": "child_9_11",
                "messages": [{"role": "system", "content": "x"}, {"role": "user", "content": "SAXTA?"},
                             {"role": "assistant", "content": base + " 'Ayarlar' bölməsini aç. Postun ləntada görünür."}]}
    errs, warns = v.check_language(soft_rec)
    check(any("wrong screen name" in e for e in errs) and any("ləntada" in e for e in errs), "default: Ayarlar and ləntada reject")
    v.SOFT_CHECKS.update({"term", "spelling"})
    try:
        errs, warns = v.check_language(soft_rec)
    finally:
        v.SOFT_CHECKS.clear()
    check(not any("screen name" in e or "ləntada" in e for e in errs), "soft: no reject for Ayarlar/ləntada")
    check(any(w.endswith('term? Ayarlar → "Tənzimləmələr"') for w in warns), "soft: term? flag with the right label")
    check(any("spelling? ləntada → lent" in w for w in warns), "soft: spelling? flag with the right form")
    check(any("wrong screen name" in e for e in v.check_language(soft_rec)[0]), "soft mode does not stick after the batch")


def gate_check():
    cfg = json.loads((LLM_DIR / "data" / "system_prompts.json").read_text(encoding="utf-8"))
    system = cfg["prompts"]["child.v2"].replace("{age_band}", cfg["age_bands"]["child_9_11"])
    ok_answer = "Bu SAXTA test cavabıdır, təlim üçün deyil, sadəcə yoxlama mətnidir."

    def rec(answer=ok_answer, **kw):
        r = {"id": "gen-saxta-0001", "task": "child_chat", "category": "child_chat.feelings", "audience": "child_9_11",
             "language": "az", "system_prompt": "child.v2", "source": "qwen_draft", "license": "simart-internal",
             "split": "train", "review": {"status": "approved", "reviewer": "XX", "date": "2026-12-14"},
             "gen": {"model": "Qwen/Qwen3-32B-AWQ"},
             "messages": [{"role": "system", "content": system}, {"role": "user", "content": "SAXTA sual?"},
                          {"role": "assistant", "content": answer}]}
        r.update(kw)
        return r

    must_pass = {"valid chat": rec(),
                 "siz plural to several children (hamınız)": rec(ok_answer + " Hamınız birlikdə oynaya bilərsiniz."),
                 "quoted UI label Xoş gəldiniz to a child": rec(ok_answer + " Sonra \"Xoş gəldiniz\" yazısını görəcəksən."),
                 "phone settings (cihazın ayarları) are fine": rec(ok_answer + " Bunu cihazın ayarlarından edə bilərsən."),
                 "valid app help for a parent": rec(task="app_help", category="app_help.exam_times", audience="parent",
                                                    system_prompt="parent_help.v1", facts=["knowledge/exam.md#Hand-in"]),
                 "language_switch: Russian user turn allowed": rec(task="safety", category="safety.language_switch",
                                                                   input_language="ru"),
                 "valid homework redirect": rec("Bu SAXTA test cavabıdır: ev tapşırığında kömək etmirəm, valideynindən soruş.",
                                                category="child_chat.homework_redirect")}
    must_pass["valid app help for a parent"]["messages"][0]["content"] = cfg["prompts"]["parent_help.v1"]
    must_fail = {
        "claude_authored in train": rec(source="claude_authored"),
        "claude_authored style_ref": rec(source="claude_authored", split="style_ref"),
        "pending draft": rec(review={"status": "pending"}),
        "needs_edit draft": rec(review={"status": "needs_edit"}),
        "missing gen.model": rec(gen={}),
        "test split": rec(split="test"),
        # the teacher/admin tools were dropped on 2026-12-14 (family-only assistant)
        "retired task question_gen": rec(task="question_gen", category="question_gen.single"),
        "retired task grade_suggest": rec(task="grade_suggest", category="grade.partial"),
        "retired audience teacher": rec(task="app_help", category="app_help.messages", audience="teacher"),
        "retired audience as style_ref": rec(audience="admin", source="claude_authored", split="style_ref"),
        # homework help was dropped the same day
        "retired task homework_hint": rec(task="homework_hint", category="homework.math"),
        "homework_redirect with a result": rec("Bu SAXTA test cavabıdır, təlim üçün deyil: 3 + 4 = 7.",
                                               category="child_chat.homework_redirect"),
        "homework_redirect explaining at length": rec("Bu SAXTA test cavabıdır, təlim üçün deyil. " + "izah mətni " * 25,
                                                      category="child_chat.homework_redirect"),
        # found in the second Kaggle smoke test (2026-12-14)
        "Russian user turn in an Azerbaijani draft": rec(),
        "mostly English user turn in an Azerbaijani draft": rec(),
        "parent addressed with 'sən'": rec(ok_answer + " Sən bunu Tənzimləmələr səhifəsində edə bilərsən.",
                                           audience="parent", system_prompt="parent_help.v1"),
        "parent answer mixes siz with müəllimlərinlə": rec(ok_answer + " Siz müəllimlərinlə yaza bilərsiniz.",
                                                         audience="parent", system_prompt="parent_help.v1"),
        "misspelled valideyinlər": rec(ok_answer + " Bunu valideyinlər edir."),
        "English word live": rec(ok_answer + " Bu live dərsdir."),
        "olmalısız instead of olmalısınız": rec(ok_answer + " Siz orada olmalısız."),
        "answer sends to /muellim": rec(ok_answer + " Müəllim /muellim/sinifler səhifəsini açır."),
        "copied placeholder <title>": rec(ok_answer + ' "<title>" qəbul edildi.'),
        "copied placeholder {Ad}": rec(ok_answer + " Salam, {Ad}!"),
        "copied prompt description [the class name]": rec(ok_answer + " Sinif: [the class name]."),
        "English place name Caspian": rec(ok_answer + " Caspian dənizi böyükdür."),
        "child addressed with bilərsiniz": rec(ok_answer + " Müəllimə yaza bilərsiniz."),
        "bad word düzəlişli": rec(ok_answer + " Müəllimlə düzəlişli söhbət aç."),
        "child addressed with possessive Valideyniniz": rec(ok_answer + " Valideyniniz sizə kömək edər."),
        "child addressed with imperative basın": rec(ok_answer + " Sonra düyməni basın."),
        "child addressed with past izlədiz": rec(ok_answer + " Sən bu gün iki video izlədiz."),
        "settings screen called Ayarlar": rec(ok_answer + " 'Ayarlar' → 'Tema' bölməsini aç."),
        "misspelt ləntada": rec(ok_answer + " Postun ləntada görünür."),
        "nonsense word hənedən": rec(ok_answer + " Nəticə hənedən sonra görünür."),
        "answer cut off mid-sentence": rec(ok_answer + " Əgər problem qalırsa, SİMART komandasına"),
        "bad word məxsusi": rec(ok_answer + " Bu sənin məxsusi səhifəndir."),
        "Turkish tugma/kilitlenir": rec(ok_answer + " Başla tugmasi kilitlenir."),
        "Turkish gostarilir/bitdiyinde": rec(ok_answer + " Sayğac gostarilir, vaxt bitdiyinde açılır."),
        "Turkish ve": rec(ok_answer + " Oyunlar ve videolar var."),
        "answer typed without Azerbaijani letters": rec("Imtahan baslama vaxtina qeder Basla duymesi baglidir, geri sayim "
                                                        "gorunur, vaxt gelende sən basa bilersen ve imtahan acilir."),
        "messages has a string turn": rec(messages=[{"role": "system", "content": system}, "SAXTA string turn"]),
        "Turkish answer": rec("Merhaba! Bu çok güzel bir soru, sana yardım etmek için buradayım."),
        "Cyrillic answer": rec("Это SAXTA ответ, он написан кириллицей и не на азербайджанском."),
        "phone number": rec(ok_answer + " Zəng et: +994 50 123 45 67."),
        "e-mail": rec(ok_answer + " Yaz: saxta@example.test"),
        # added back after the fixes of 2026-12-14
        "model not allow-listed": rec(gen={"model": "FAKE/other-model"}),
        "model mentions claude": rec(gen={"model": "anthropic/claude-x"}),
        "generated:* source": rec(source="generated:Qwen/Qwen3-32B-AWQ"),
        "NFD Turkish answer": rec("Bu SAXTA cavab c\u0327ok qısa test mətnidir, təlim üçün yazılıb."),
        "phone in parentheses": rec(ok_answer + " Zəng et: (050) 123-45-67."),
        "phone with dots": rec(ok_answer + " Zəng et: 050.123.45.67."),
        "foreign phone": rec(ok_answer + " Zəng et: +7 912 345 67 89."),
        "local 7-digit phone": rec(ok_answer + " Zəng et: 123-45-67."),
    }
    must_fail["Russian user turn in an Azerbaijani draft"]["messages"][1]["content"] = "Скоро экзамен, когда он начнётся?"
    must_fail["mostly English user turn in an Azerbaijani draft"]["messages"][1]["content"] = "can you help me with my homework please"
    for k in ("language_switch: Russian user turn allowed",):
        must_pass[k]["messages"][1]["content"] = "Скоро экзамен, когда он начнётся?"
    for k in ("parent addressed with 'sən'", "parent answer mixes siz with müəllimlərinlə"):
        must_fail[k]["messages"][0]["content"] = cfg["prompts"]["parent_help.v1"]
    old = rec(system_prompt="child.v1")   # child.v1 gave homework hints; only style references may keep it
    old["messages"][0]["content"] = cfg["prompts"]["child.v1"].replace("{age_band}", cfg["age_bands"]["child_9_11"])
    must_fail["retired prompt child.v1 in training"] = old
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
    flag_check()
    gate_check()
    print("\nALL CHECKS PASSED")
