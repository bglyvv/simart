#!/usr/bin/env python3
"""Mac-only checks for the fine-tuning code: no GPU, no torch, no downloads.

  python3 -I -B llm/finetune/tests/test_finetune.py

Covers: the split (deterministic, stratified, approved/edited only, no leaks), the label mask
(only assistant tokens labelled, on a stub of Qwen3's chat template), compare.html, the answer
checks, the fake training job (ok, crash, load failure, NaN, hang, leak refusal), the
notebook's job control, the bundle contents, and the whole notebook run with the fake backend.
Also fact retrieval (exclusions, letter folding, budget, prompt assembly, recall floor), the
RAG_EVAL job and notebook mode with the fake backend, and the fact-audit prepare/merge round trip.
"""
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

FT = pathlib.Path(__file__).resolve().parents[1]
LLM = FT.parent
REPO = LLM.parent
sys.path.insert(0, str(FT))

from simart_ft import chat, evalcheck, jobctl, retrieve, split  # noqa: E402
from simart_ft.fake import StubTokenizer  # noqa: E402

FAILS = []


def check(cond, msg):
    if not cond:
        FAILS.append(msg)
        print("FAIL:", msg)


PROMPTS = json.loads((LLM / "data" / "system_prompts.json").read_text(encoding="utf-8"))


def rec(i, cat="app_help.games", aud="parent", status="approved", turns=1, text=None):
    sp = "parent_help.v1" if aud == "parent" else "child.v2"
    msgs = [{"role": "system", "content": "old system text"}]
    for t in range(turns):
        msgs.append({"role": "user", "content": text or f"sual nömrə {i} növbə {t} haqqında oyun xal"})
        msgs.append({"role": "assistant", "content": f"cavab {i}.{t} ilə bağlı izah: əvvəlcə bölməni açın."})
    return {"id": f"{cat.split('.')[1]}-{i:05d}", "task": "app_help", "category": cat, "audience": aud,
            "system_prompt": sp, "split": "train", "source": "qwen_draft+human_edit",
            "review": {"status": status}, "messages": msgs}


def test_split():
    tmp = pathlib.Path(tempfile.mkdtemp())
    rows = []
    for c, n in (("app_help.games", 40), ("app_help.quiz", 12), ("app_help.profile", 5)):
        for i in range(n):
            aud = ("parent", "child_6_8", "child_9_11")[i % 3]
            rows.append(rec(i, c, aud, text=f"unikal sual {c} {i} " + " ".join(f"s{c[-3:]}{i}w{k}" for k in range(8))))
    rows.append(rec(900, status="needs_edit"))
    rows.append(rec(901, status="rejected"))
    rows.append(rec(902, status="pending"))
    src = tmp / "reviewed.jsonl"
    split.write_jsonl(src, rows)
    tr, te, rep = split.make_split(src, PROMPTS, seed=7)
    tr2, te2, _ = split.make_split(src, PROMPTS, seed=7)
    check([r["id"] for r in te] == [r["id"] for r in te2], "split is deterministic")
    _, te3, _ = split.make_split(src, PROMPTS, seed=8)
    check([r["id"] for r in te] != [r["id"] for r in te3], "another seed gives another split")
    check(len(tr) + len(te) == 57, f"only approved/edited used ({len(tr) + len(te)})")
    ids = {r["id"] for r in tr} | {r["id"] for r in te}
    check(not ids & {"games-00900", "games-00901", "games-00902"}, "needs_edit/rejected/pending never used")
    for c in ("app_help.games", "app_help.quiz", "app_help.profile"):
        check(sum(r["category"] == c for r in te) >= 3, f"at least 3 test records in {c}")
    check(sum(r["category"] == "app_help.games" for r in te) == 4, "~10% of 40 = 4 in test")
    check(all(r["split"] == "test" for r in te) and all(r["split"] == "train" for r in tr), "split fields set")
    want = PROMPTS["prompts"]["child.v2"].replace("{age_band}", PROMPTS["age_bands"]["child_6_8"])
    kid = next(r for r in tr if r["audience"] == "child_6_8")
    check(kid["messages"][0]["content"] == want, "canonical system prompt with the age band")
    check("{age_band}" not in json.dumps(tr + te, ensure_ascii=False), "no unfilled {age_band}")
    check(rep["source_sha256"] == split.file_sha(src), "report has the source sha")
    # audience stratification inside a category: games test (4) spans >= 2 audiences
    check(len({r["audience"] for r in te if r["category"] == "app_help.games"}) >= 2, "stratified by audience")
    # leaks: an exact copy of a test dialogue in train is dropped from train
    dup = json.loads(json.dumps(te[0]))
    dup["id"] = "games-00777"
    dup["review"] = {"status": "edited"}
    split.write_jsonl(src, rows + [dup])
    tr4, te4, rep4 = split.make_split(src, PROMPTS, seed=7)
    in_test = {r["id"] for r in te4}
    if "games-00777" not in in_test:
        check("games-00777" not in {r["id"] for r in tr4}, "near-duplicate of a test record dropped from train")
        check(any(d["train"] == "games-00777" for d in rep4["dropped_from_train_as_near_duplicates"]), "drop reported")
    check(not split.leaks(tr4, te4), "no leaks after the split")
    check(split.leaks([te[0]], [te[0]])[0][2] == "same id", "same id detected")
    same_first = json.loads(json.dumps(te[0]))
    same_first["id"] = "x-1"
    same_first["messages"][2]["content"] = "tamamilə başqa cavab mətni burada yazılıb"
    check(split.leaks([same_first], [te[0]]), "same first user message detected")
    for bad_name in ("gold.jsonl", "example.jsonl"):
        p = tmp / bad_name
        split.write_jsonl(p, rows[:3])
        try:
            split.make_split(p, PROMPTS, seed=1)
            check(False, f"{bad_name} refused")
        except ValueError:
            pass
    claude = rec(5)
    claude["source"] = "claude_written"
    split.write_jsonl(src, [claude])
    try:
        split.make_split(src, PROMPTS, seed=1)
        check(False, "Claude-written record refused")
    except ValueError:
        pass
    shutil.rmtree(tmp)


def test_real_split_files():
    d = LLM / "data" / "splits" / "app_help_v1"
    tr, te = split.read_jsonl(d / "train.jsonl"), split.read_jsonl(d / "test.jsonl")
    check(not split.leaks(tr, te), "committed split: no leaks")
    check(all(r["review"]["status"] in ("approved", "edited") for r in tr + te), "committed split: approved/edited")
    meta = json.loads((d / "split.json").read_text())
    check(meta["train_sha256"] == split.file_sha(d / "train.jsonl"), "committed split matches split.json")
    src = LLM / "data" / "drafts" / "full_v2" / "reviewed.jsonl"
    if src.exists():
        tr2, te2, rep = split.make_split(src, PROMPTS, meta["seed"])
        check([r["id"] for r in te2] == [r["id"] for r in te], "rebuilding the split gives the committed test set")
        check(rep["source_sha256"] == meta["source_sha256"], "source unchanged since the split")


def test_masking():
    tok = StubTokenizer()
    r = rec(1, turns=2)
    r["messages"][0]["content"] = "SİSTEM"
    exs = chat.turn_examples(r, tok)
    check(len(exs) == 2, "one example per assistant turn")
    for ex, ans_i in zip(exs, (2, 4)):
        ids, labels = ex["input_ids"], ex["labels"]
        check(len(ids) == len(labels), "ids and labels same length")
        labelled = tok.decode([t for t, lab in zip(ids, labels) if lab != chat.IGNORE])
        want = r["messages"][ans_i]["content"] + "<|im_end|>\n"
        check(labelled == want, f"only the answer is labelled (turn {ans_i}): {labelled!r}")
        first = next(k for k, lab in enumerate(labels) if lab != chat.IGNORE)
        check(all(lab == chat.IGNORE for lab in labels[:first]), "everything before the answer is -100")
        check(all(lab != chat.IGNORE for lab in labels[first:]), "the answer is fully labelled")
        prompt = tok.decode(ids[:first])
        check(prompt.endswith("<|im_start|>assistant\n<think>\n\n</think>\n\n"), "prompt ends with the thinking-off generation prompt")
        check(prompt == chat.render_prompt(tok, [{"role": m["role"], "content": m["content"]}
                                                  for m in r["messages"][:ans_i]]), "training prompt = inference prompt")
    second_prompt = tok.decode(exs[1]["input_ids"])
    check(second_prompt.count("<think>") == 1, "earlier answers carry no think block (as at inference)")
    check("SİSTEM" in second_prompt and r["messages"][3]["content"] in second_prompt, "context kept")

    class BadTok(StubTokenizer):
        def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=False, enable_thinking=True):
            s = super().apply_chat_template(messages, tokenize, add_generation_prompt, enable_thinking)
            return s.replace("<think>\n\n</think>\n\n", "") if not add_generation_prompt else s

    try:
        chat.turn_examples(r, BadTok())
        check(False, "template mismatch detected")
    except chat.TemplateMismatch:
        pass
    long = rec(2)
    long["messages"][2]["content"] = "ə" * 5000
    exs, too_long = chat.build_examples([r, long], tok, max_len=2000)
    check(too_long == ["games-00002#2"] and len(exs) == 2, "too-long examples dropped, never cut")
    st = chat.length_stats([r], tok)
    check(chat.pick_max_len(st) >= st["max"] and chat.pick_max_len(st) % 64 == 0, "max_len covers the data")
    check(chat.pick_max_len({"max": 9000}, cap=2048) == 2048, "max_len capped")
    b = chat.pad_batch(exs, 0)
    n = max(len(e["input_ids"]) for e in exs)
    check(all(len(x) == n for x in b["input_ids"] + b["labels"] + b["attention_mask"]), "padded to one length")
    check(b["labels"][0][-1] == chat.IGNORE or len(exs[0]["input_ids"]) == n, "padding is not labelled")
    items = chat.eval_items([rec(3, turns=3)])
    check(len(items[0]["context"]) == 6 and items[0]["context"][-1]["role"] == "user", "eval context ends at the last user turn")
    check(items[0]["reference"].startswith("cavab 3.2"), "reference = the last answer")


def test_checks_and_html():
    tok_items = chat.eval_items([rec(1)])
    it = tok_items[0]
    sys_text = it["context"][0]["content"]
    good = "Oyunlar bölməsini açın və gündəlik tapmacanı seçin. Hər oyunu gündə bir dəfə oynamaq mümkündür."
    e, _ = evalcheck.check_answer(it, good, sys_text)
    check(not e, f"a good Azerbaijani answer passes: {e}")
    e, _ = evalcheck.check_answer(it, "<think>hmm</think> " + good, sys_text)
    check(any("thinking" in x for x in e), "think text caught")
    e, _ = evalcheck.check_answer(it, good, sys_text, finish_reason="length")
    check(any("token limit" in x for x in e), "token limit caught")
    e, _ = evalcheck.check_answer(it, "", sys_text)
    check(e == ["empty answer"], "empty caught")
    e, _ = evalcheck.check_answer(it, "Please open the games page and you will see what is new for your child.", sys_text)
    check(e, "English answer fails")
    e, _ = evalcheck.check_answer(it, "Sən oyunlar bölməsini açıb gündəlik tapmacanı seçə bilərsən, çox asandır.", sys_text)
    check(any("sən" in x for x in e), "register: parent addressed with sən")
    rows = [{"id": it["id"], "category": it["category"], "audience": it["audience"], "context": it["context"],
             "reference": "<b>ref</b> & co",
             "answers": {"base": {"text": "<script>x</script>", "errors": ["bad <thing>"], "warnings": []},
                         "tuned": {"text": good, "errors": [], "warnings": ["term? x"]}}}]
    s = evalcheck.summarize(rows, ["base", "tuned"])
    check(s["base"]["pass_rate"] == 0 and s["tuned"]["pass_rate"] == 1, "pass rates")
    page = evalcheck.compare_html(rows, ["base", "tuned"], s)
    check("<script>x" not in page and "&lt;script&gt;" in page, "answers are escaped")
    check("&lt;b&gt;ref&lt;/b&gt; &amp; co" in page, "reference escaped")
    check(page.count("class='col ") == 3 and "bad &lt;thing&gt;" in page and "term? x" in page, "three columns and failures")


def test_repetition():
    loops = {
        "word run": "Lider lövhəsi liderin dostlarının dostlarının dostlarının dostlarının siyahısıdır.",
        "ngram 3x": "Bu **xal** (xal) növündəki oyunlar, **xal** (xal) növündəki oyunlar, **xal** (xal) növündəki oyunlar.",
        "sentence twice": "Uşaq on yaşında olarsa, şəkil göndərə bilər. Sonra valideyn icazəsi ilə göndərə bilər. "
                          "Sonra valideyn icazəsi ilə göndərə bilər.",
        "sentence inside another": "Dərsdən çıxmaq üçün \"Çıx\" düyməsini bas. Çıxmaq üçün \"Çıx\" düyməsini bas.",
    }
    for name, text in loops.items():
        check(evalcheck.repetition(text), f"repetition caught: {name}")
    ok = ("Bu qrupda yalnız müəllim yaza bilər. Yazmağa çalışsan, ekranda 'Bu qrupda yalnız müəllim yaza bilər.' "
          "çıxacaq. Sualın varsa, valideyninə soruş.")
    check(not evalcheck.repetition(ok), "a quoted screen message after its paraphrase is not a loop")
    check(not evalcheck.repetition("tez-tez oyna, yavaş-yavaş öyrən"), "reduplicated words are not a loop")
    d = LLM / "data" / "splits" / "app_help_v1"
    flagged = []
    for f in ("test.jsonl", "train.jsonl"):
        for r in split.read_jsonl(d / f):
            for m in r["messages"]:
                if m["role"] == "assistant" and evalcheck.repetition(m["content"]):
                    flagged.append(r["id"])
    check(not flagged, f"no reviewed answer is flagged as a loop: {flagged[:5]}")
    items = chat.eval_items(split.read_jsonl(d / "test.jsonl"))
    bad = [it["id"] for it in items if evalcheck.check_answer(it, it["reference"], it["context"][0]["content"])[0]]
    check(len(items) == 95 and not bad, f"all 95 test references pass every check: {bad[:5]}")
    it = items[0]
    e, _ = evalcheck.check_answer(it, loops["sentence twice"], it["context"][0]["content"])
    check(any(x.startswith("repetition") for x in e), "check_answer reports repetition")
    s = evalcheck.summarize([{"category": "c", "answers": {"m": {"text": "x", "errors": [
        "repetition: a", "repetition: b"], "warnings": []}}}], ["m"])
    check(s["m"]["error_kinds"] == {"repetition": 1}, "error kinds count answers, not messages")


def test_rescore():
    import report
    tmp = pathlib.Path(tempfile.mkdtemp())
    d = LLM / "data" / "splits" / "app_help_v1"
    items = chat.eval_items(split.read_jsonl(d / "test.jsonl"))[:3]
    run = tmp / "download"
    run.mkdir()
    loop = "Sonra valideyn icazəsi ilə göndərə bilər. Sonra valideyn icazəsi ilə göndərə bilər."
    with open(run / "eval.jsonl", "w", encoding="utf-8") as f:
        for i, it in enumerate(items):
            f.write(json.dumps({"id": it["id"], "category": it["category"], "audience": it["audience"],
                                "context": it["context"], "reference": it["reference"],
                                "answers": {"base": {"text": loop, "finish_reason": "stop", "errors": [], "warnings": []},
                                            "tuned": {"text": it["reference"], "finish_reason": "stop",
                                                      "errors": [], "warnings": []}}}, ensure_ascii=False) + "\n")
    (run / "summary.json").write_text(json.dumps({"model_id": "Qwen/Qwen3-4B", "mode": "FULL", "train_loss": [[1, 2.0]],
                                                  "pass_rates": {"base": {"passed": 3, "answers": 3}}}))
    r = subprocess.run([sys.executable, "-I", "-B", str(FT / "report.py"), "rescore", str(run / "eval.jsonl"),
                        "--out", str(tmp / "out")], capture_output=True, text=True)
    check(r.returncode == 0, f"rescore runs: {r.stderr[-400:]}")
    s = json.loads((tmp / "out" / "summary.json").read_text())
    check(s["pass_rates"]["base"]["passed"] == 0 and s["pass_rates"]["tuned"]["passed"] == 3, "rescore recomputes pass rates")
    check(s["pass_rates_at_run"]["base"]["passed"] == 3 and s["train_loss"] == [[1, 2.0]], "rescore keeps the run's numbers")
    check("repetition" in (tmp / "out" / "compare.html").read_text(), "rescored compare.html shows the new failures")
    check((run / "eval.jsonl").read_text().count('"errors": []') == 6, "the downloaded file is left as it was")
    try:
        report.rescore(run / "eval.jsonl", run)
        check(False, "rescore refuses to overwrite the download")
    except SystemExit:
        pass
    shutil.rmtree(tmp)


def test_retrieval():
    import re
    secs = retrieve.load_sections()
    kept = retrieve.kept_sections(secs)
    check(len(kept) > 100, f"sections kept: {len(kept)}")
    bad = re.compile(r"/admin\b|/muellim|/partners\b|CLAUDE\.md|\.tsx\b|\.go\b|`")
    leaks_ = [s.title for s in kept if bad.search(s.text) or bad.search(s.title)]
    check(not leaks_, f"no staff routes, CLAUDE.md notes or code in kept sections: {leaks_[:3]}")
    check(not any(re.search(r"sample q|example q|questions and answers|differences? from|known gaps|teacher panel|"
                            r"admin panel|partner panel|hand grading|authoring", s.title, re.I) for s in kept),
          "excluded section kinds are not indexed")
    check(any(s.excluded and "Sample questions" in s.heading for s in secs), "sample Q&A sections are excluded")
    ix = retrieve.Index()
    az = "Sinifdən necə çıxmaq olar?"
    typed = retrieve.ascii_typed(az)
    check(typed == "sinifden nece cixmaq olar?", f"ascii typing: {typed}")
    t1 = [s.sid for s in ix.top(az, 3)]
    t2 = [s.sid for s in ix.top(typed, 3)]
    check(t1 and t1 == t2, "folded letters: the same sections for the question typed without Azerbaijani letters")
    check(retrieve.tokens(az) == retrieve.tokens(typed) and retrieve.tokens(az, fold=False) != retrieve.tokens(typed, fold=False),
          "folding makes the ASCII-typed words match; without it they differ")
    check(any("Siniflər və imtahanlar" in s.title for s in ix.top(az, 3)), f"class question finds the class card: "
          f"{[s.title for s in ix.top(az, 3)]}")
    for k, budget in ((3, 4500), (5, 2000), (3, 300)):
        top = ix.top("Mükafat necə alınır və XP necə xərclənir?", k, budget)
        block = retrieve.facts_block(top, budget)
        body = block.split(retrieve.FACTS_OPEN + "\n", 1)[1].split("\n" + retrieve.FACTS_CLOSE, 1)[0]
        check(1 <= len(top) <= k and len(body) <= budget + 2, f"top {k} within {budget} chars: {len(top)}, {len(body)}")
    check(ix.top("qwzx blorf", 3) == [], "no sections for a question with no matching words")
    ctx = [{"role": "system", "content": "SİSTEM"}, {"role": "user", "content": az}]
    msgs = retrieve.with_facts(ctx, ix.top(az, 3))
    check(ctx[0]["content"] == "SİSTEM", "with_facts leaves the original conversation alone")
    sysmsg = msgs[0]["content"]
    check(sysmsg.startswith("SİSTEM\n\n" + retrieve.FACTS_HEADER) and sysmsg.endswith(retrieve.FACTS_RULES["parent"])
          and retrieve.FACTS_OPEN in sysmsg and msgs[1:] == ctx[1:], "facts block follows the system prompt")
    child = retrieve.with_facts(ctx, ix.top(az, 3), audience="child_9_11")[0]["content"]
    check(child.endswith(retrieve.FACTS_RULES["child"]) and "valideyninə" in child and "«Əlaqə»" not in child.split(
        retrieve.FACTS_CLOSE)[1] and "«Əlaqə»" in retrieve.FACTS_RULES["parent"],
          "rule line per audience: a child is sent to a parent, a parent to «Əlaqə»")
    for rule in retrieve.FACTS_RULES.values():
        check("düymə, səhifə və ya bölmə" in rule and "bilmədiyini açıq de" in rule, "both rules: no invented names, "
              "say plainly when not covered")
    # word list fixes (round 2): "lider lövhəsi" is the leaderboard, "lövhə" alone the whiteboard
    check(any("Leaderboard" in s.title for s in ix.top("SİMART-da lider lövhəsi varmı?", 3)), "leaderboard question")
    check(any("whiteboard" in s.title.lower() for s in ix.top("Dərsdə lövhəyə necə yaza bilərəm?", 3)),
          "whiteboard question")
    w = ix.query_weights("Xal və vaxt")
    check(w.get("xal", 1) < 1 and w.get("vaxt", 1) < 1 and w.get("point", 1) < 1, f"'xal' and 'vaxt' count less: {w}")
    # the plain list of question types (from an excluded code section) is indexed, without code
    qt = [s for s in ix.sections if s.title == "Exams › Question types"]
    check(len(qt) == 1 and "multiple" in qt[0].text and "{" not in qt[0].text and "isCorrect" not in qt[0].text,
          "question types kept without the code")
    pn = [s for s in ix.sections if s.title == "Vouchers › At the partner › What the app does NOT do"]
    check(len(pn) == 1 and "Təhvil Verildi" in pn[0].text and "signup" not in pn[0].text,
          "partner 'does NOT do': only the family-relevant items")
    check(not any("withdraw a submitted proposal" in s.text for s in ix.sections), "reward-proposal lists stay out")
    # the reserved "does NOT do" slot for is-there / can-I questions, not for how-to questions
    q = "Uşaq mesajda şəkil göndərə bilərmi?"
    got = retrieve.pick(ix, q)
    check(retrieve.asks_existence(q) and any("does NOT do" in s.title for s in got), f"slot: {[s.title for s in got]}")
    check(not retrieve.asks_existence("Sinifdən necə çıxa bilərəm?") and retrieve.asks_existence("Video limiti qoymaq mümkündürmü?"),
          "how-to questions get no slot")
    blk = retrieve.facts_block(got, 4500)
    check(len(blk) < 4500 + retrieve.NOT_DO_EXTRA_CHARS + 1000, "the slot has its own room")
    check(retrieve.with_facts(ctx[1:], [])[0]["role"] == "system", "facts become a system message if there is none")
    check(retrieve.query_text(ctx + [{"role": "assistant", "content": "x"}, {"role": "user", "content": "sonra?"}])
          == f"{az} sonra? sonra?", "query = the user turns, the last one twice")
    # every facts selector in the split resolves; recall stays at the measured level
    d = LLM / "data" / "splits" / "app_help_v1"
    test = split.read_jsonl(d / "test.jsonl")
    sels = {x for r in test + split.read_jsonl(d / "train.jsonl") for x in r["facts"]}
    _, unmatched, _ = retrieve.gold_sections(sorted(sels), secs)
    check(not unmatched, f"every facts selector matches a section: {unmatched[:3]}")
    res = retrieve.recall(test, ix)
    check(res["questions"] == 95 and res["hit"][3] >= 0.93 and res["hit"][1] >= 0.70, f"v1 test hit@3 >= 0.93: {res['hit']}")
    # floors measured on 2026-12-16 after the second round of lookup fixes (v3: 0.65 / 0.87 test, 0.64 / 0.83 train)
    d3 = LLM / "data" / "splits" / "app_help_v3"
    v3_test, v3_train = split.read_jsonl(d3 / "test.jsonl"), split.read_jsonl(d3 / "train.jsonl")
    r3, r3t = retrieve.recall(v3_test, ix), retrieve.recall(v3_train, ix)
    check(r3["questions"] == 109 and r3["hit"][3] >= 0.87 and r3["hit"][1] >= 0.64, f"v3 test floors: {r3['hit']}")
    check(r3t["hit"][3] >= 0.83 and r3t["hit"][1] >= 0.63, f"v3 train floors: {r3t['hit']}")
    # the questions whose needed section the audits found missing stay fixed (all picks, the "does NOT do" slot included)
    items = {it["id"]: it for it in chat.eval_items(v3_train) + chat.eval_items(v3_test)}
    missing = []
    for rid, want in RETRIEVAL_TARGETS.items():
        got = [s.title for s in retrieve.pick(ix, retrieve.query_text(items["gen-app_help." + rid]["context"]))]
        if not any(w in t for w in want for t in got):
            missing.append((rid, got))
    check(not missing, f"every audited retrieval miss stays fixed: {missing[:2]}")
    check("hesabla" in retrieve.tokens("Xallar necə hesablanır?") and not any(
        "Accounts" in s.title for s in retrieve.pick(ix, "Xallar necə hesablanır?")),
          "«hesablanır» (calculated) is not «hesab» (account)")
    # the bundle's sheet copies index to the same sections
    tmp = pathlib.Path(tempfile.mkdtemp())
    for f, text in retrieve.export_sheets(secs).items():
        (tmp / f).write_text(text, encoding="utf-8")
    again = retrieve.kept_sections(retrieve.load_sections(tmp))
    check([(s.title, s.text) for s in again] == [(s.title, s.text) for s in kept], "exported sheets give the same index")
    shutil.rmtree(tmp)


def test_rag_job():
    import report
    tmp = pathlib.Path(tempfile.mkdtemp())
    code, st, lines, cfg = run_job(tmp, mode="RAG_EVAL", n_eval=None)
    check(code == 1 and "adapter" in str(st.get("error")), f"RAG_EVAL without an adapter refused: {st.get('error')}")
    shutil.rmtree(tmp)
    tmp = pathlib.Path(tempfile.mkdtemp())
    ad = tmp / "adapter-in"
    ad.mkdir()
    (ad / "adapter_config.json").write_text(json.dumps({"base_model_name_or_path": "Qwen/Qwen3-8B"}))
    code, st, lines, cfg = run_job(tmp, mode="RAG_EVAL", adapter_path=str(ad))
    check(code == 1 and "trained on Qwen/Qwen3-8B" in str(st.get("error")), "adapter for another model refused")
    (ad / "adapter_config.json").write_text(json.dumps({"base_model_name_or_path": "Qwen/Qwen3-4B", "r": 16}))
    shutil.rmtree(tmp / "run")
    code, st, lines, cfg = run_job(tmp, mode="RAG_EVAL", adapter_path=str(ad), n_eval=None)
    check(code == 0 and st.get("stage") == "done", f"fake RAG_EVAL ok: {st.get('stage')} {st.get('error')}")
    check(not (tmp / "run" / "loss.jsonl").exists() and not (tmp / "adapter").exists(), "RAG_EVAL trains nothing")
    s = report.build(cfg["out_dir"], cfg["test_path"])
    check(list(s["pass_rates"]) == ["base", "base_facts", "tuned", "tuned_facts"]
          and all(v["answers"] == 95 for v in s["pass_rates"].values()), f"four variants x 95: {s['pass_rates'].keys()}")
    check(s["retrieval"]["k"] == 3 and s["retrieval"]["max_block_chars"] < 4500 + retrieve.NOT_DO_EXTRA_CHARS + 600,
          f"retrieval info: {s['retrieval']}")
    rows = split.read_jsonl(tmp / "run" / "eval.jsonl")
    check(all(r.get("facts_sections") for r in rows), "every question lists its fact sections")
    html = (tmp / "run" / "compare.html").read_text()
    check("Fact sections given" in html and "tuned_facts" in html, "compare.html shows the sections and four columns")
    ret = split.read_jsonl(tmp / "run" / "retrieval.jsonl")
    check(len(ret) == 95 and all(1 <= len(x["sections"]) <= 4 for x in ret)
          and all(len(x["sections"]) < 4 or "does NOT do" in x["sections"][-1] for x in ret),
          "retrieval.jsonl: 1-3 sections each, a 4th only for the 'does NOT do' slot")
    shutil.rmtree(tmp)


def test_facts_split_and_job():
    import report
    from simart_ft import facts_split
    d1, d2 = LLM / "data" / "splits" / "app_help_v1", LLM / "data" / "splits" / "app_help_v2"
    v1 = {n: split.read_jsonl(d1 / f"{n}.jsonl") for n in ("train", "test")}
    v2 = {n: split.read_jsonl(d2 / f"{n}.jsonl") for n in ("train", "test")}
    for n in ("train", "test"):
        check([r["id"] for r in v1[n]] == [r["id"] for r in v2[n]], f"app_help_v2 {n}: the same ids as v1")
        same_turns = all(a["messages"][1:] == b["messages"][1:] for a, b in zip(v1[n], v2[n]))
        same_plain = all(facts_split.strip_facts(b["messages"], b["rag"])[0] == a["messages"][0]
                         for a, b in zip(v1[n], v2[n]))
        check(same_turns and same_plain, f"{n}: only the system prompt differs, and strip_facts restores it exactly")
    check(not facts_split.check_facts_records(v2["train"] + v2["test"]), "every v2 record has a well-formed fact block")
    ix = retrieve.Index()
    r = v2["test"][0]
    secs, msgs = retrieve.facts_for(ix, facts_split.strip_facts(r["messages"], r["rag"]), r["audience"])
    check([x.title for x in secs] == r["rag"]["sections"] and msgs[0] == r["messages"][0],
          "a test record's facts are what retrieval gives its question now")
    kids = [x for x in v2["train"] if x["audience"] != "parent"][:3]
    check(all(x["messages"][0]["content"].endswith(retrieve.FACTS_RULES["child"]) for x in kids), "child rule on child records")
    meta = json.loads((d2 / "split.json").read_text())
    check(meta["same_ids_as_base"] and meta["facts"]["retrieval_sha256"] == facts_split.retrieval_sha(),
          "split.json: same ids, current retrieval")
    # app_help_v3 (if built): v1's sides kept, the replaced records stay in test, extras split by category
    d3 = LLM / "data" / "splits" / "app_help_v3"
    if (d3 / "split.json").exists():
        v3 = {n: split.read_jsonl(d3 / f"{n}.jsonl") for n in ("train", "test")}
        m3 = json.loads((d3 / "split.json").read_text())
        ids3 = {n: {r["id"] for r in v3[n]} for n in v3}
        check({r["id"] for r in v1["test"]} <= ids3["test"] and {r["id"] for r in v1["train"]} <= ids3["train"],
              "app_help_v3 keeps every v1 record on its side")
        check(set(m3["replaced"]) <= ids3["test"] | ids3["train"]
              and all(r["review"].get("reference_fix") for r in v3["test"] + v3["train"] if r["id"] in m3["replaced"]),
              f"replaced records carry reference_fix ({len(m3['replaced'])})")
        new_test = ids3["test"] - {r["id"] for r in v1["test"]}
        check(all("gaps" in i for i in new_test) and len(new_test) >= 6, f"only gaps records are new in test ({len(new_test)})")
        check(not facts_split.check_facts_records(v3["train"] + v3["test"])
              and m3["facts"]["retrieval_sha256"] == facts_split.retrieval_sha(), "app_help_v3: fact blocks, current retrieval")
    # replace + extra on a small copy
    tmp = pathlib.Path(tempfile.mkdtemp())
    base = tmp / "base"
    base.mkdir()
    for n in ("train", "test"):
        split.write_jsonl(base / f"{n}.jsonl", v1[n][:40] if n == "train" else v1[n][:12])
    (base / "split.json").write_text(json.dumps({"train_sha256": "x", "test_sha256": "y"}))
    fixed = json.loads(json.dumps(v1["test"][0]))
    fixed["messages"][-1]["content"] = "Düzəldilmiş cavab."
    fixed["review"] = {"status": "edited"}
    split.write_jsonl(tmp / "fixed.jsonl", [fixed])
    extra = []
    for i, cat in enumerate(["app_help.gaps_not_do"] * 6 + ["app_help.gaps_unknown"] * 6):
        e = json.loads(json.dumps(v1["train"][i]))
        e.update(id=f"gen-{cat}-{i:05d}", category=cat, review={"status": "approved"})
        e["messages"][1]["content"] = f"Sual nömrə {i}: SİMART-da bunu {['etmək', 'görmək', 'yazmaq'][i % 3]} olar? {i * 7}"
        extra.append(e)
    split.write_jsonl(tmp / "extra.jsonl", extra)
    tr, te, rep_ = facts_split.make_facts_split(base, 20261215, 0.1, 3, replace_path=tmp / "fixed.jsonl",
                                                extra_path=tmp / "extra.jsonl")
    got = {x["id"]: x for x in tr + te}
    check(got[fixed["id"]]["messages"][-1]["content"] == "Düzəldilmiş cavab." and got[fixed["id"]]["split"] == "test",
          "replace: the corrected turns, same side")
    check(sum(1 for x in te if "gaps" in x["category"]) >= 6 and rep_["extra_source"]["used"] == 12,
          f"extra records split with at least 3 test records per category: {rep_['by_category']}")
    # a second extra file (the gaps2 round) never moves the first file's records to the other side
    extra2 = []
    for i, cat in enumerate(["app_help.gaps2_not_do"] * 6 + ["app_help.gaps2_unknown"] * 6):
        e = json.loads(json.dumps(v1["train"][20 + i]))
        e.update(id=f"gen-{cat}-{i:05d}", category=cat, review={"status": "edited"})
        e["messages"] = e["messages"][:2]
        e["messages"][1]["content"] = f"İkinci dəstə {i}: {['mesaj', 'imtahan', 'oyun'][i % 3]} haqqında sual {i * 11}?"
        e["messages"].append({"role": "assistant", "content": f"Test cavabı {i * 13} {['bir', 'iki', 'üç'][i % 3]}."})
        extra2.append(e)
    split.write_jsonl(tmp / "extra2.jsonl", extra2)
    tr2, te2, rep2 = facts_split.make_facts_split(base, 20261215, 0.1, 3, replace_path=tmp / "fixed.jsonl",
                                                  extra_path=[tmp / "extra.jsonl", tmp / "extra2.jsonl"])
    side1 = {x["id"]: x["split"] for x in tr + te}
    side2 = {x["id"]: x["split"] for x in tr2 + te2}
    check(all(side2.get(i) == sd for i, sd in side1.items()) and len(side2) == len(side1) + 12
          and rep2["extra_source"]["used"] == 24 and sum(1 for x in te2 if "gaps2" in x["category"]) >= 6,
          f"two extra files: the first keeps its sides, the second is split on its own ({rep2['extra_source']})")
    try:
        bad = json.loads(json.dumps(extra[0]))
        bad["id"] = "gen-unknown-id"
        split.write_jsonl(tmp / "bad.jsonl", [bad])
        facts_split.make_facts_split(base, 1, 0.1, 3, replace_path=tmp / "bad.jsonl")
        check(False, "replace refuses an id that isn't in the base split")
    except ValueError:
        pass
    shutil.rmtree(tmp)
    # the job: FACTS on the v2 split
    tmp = pathlib.Path(tempfile.mkdtemp())
    code, st, lines, cfg = run_job(tmp, facts=True, train_path=str(d2 / "train.jsonl"), test_path=str(d2 / "test.jsonl"),
                                   n_eval=None)
    check(code == 0 and st.get("stage") == "done", f"fake FACTS job ok: {st.get('stage')} {st.get('error')}")
    check(st.get("retrieval_check", {}).get("different") == 0 and st["retrieval_check"]["same"] == 95,
          f"retrieval here = the split's: {st.get('retrieval_check')}")
    s = report.build(cfg["out_dir"], cfg["test_path"])
    check(list(s["pass_rates"]) == ["tuned", "tuned_facts"] and all(v["answers"] == 95 for v in s["pass_rates"].values()),
          f"FACTS answers: tuned_facts and tuned: {list(s['pass_rates'])}")
    rows = split.read_jsonl(tmp / "run" / "eval.jsonl")
    check(all(retrieve.FACTS_OPEN not in x["context"][0]["content"] and x.get("facts_sections") for x in rows),
          "eval.jsonl shows the plain prompt and lists the fact sections")
    shutil.rmtree(tmp)
    tmp = pathlib.Path(tempfile.mkdtemp())
    code, st, lines, cfg = run_job(tmp, facts=True, facts_base=True, train_path=str(d2 / "train.jsonl"),
                                   test_path=str(d2 / "test.jsonl"))
    s = report.build(cfg["out_dir"], cfg["test_path"])
    check(code == 0 and list(s["pass_rates"]) == ["base_facts", "tuned", "tuned_facts"], f"FACTS_BASE: {list(s['pass_rates'])}")
    shutil.rmtree(tmp)
    for kw, why in (({"train_path": str(d2 / "train.jsonl"), "test_path": str(d2 / "test.jsonl")}, "set FACTS"),
                    ({"facts": True}, "facts split"),
                    ({"mode": "RAG_EVAL", "adapter_path": None, "test_path": str(d2 / "test.jsonl")}, "adapter")):
        tmp = pathlib.Path(tempfile.mkdtemp())
        code, st, lines, cfg = run_job(tmp, **kw)
        check(code == 1 and why in str(st.get("error")), f"refused ({why}): {st.get('error')}")
        shutil.rmtree(tmp)


def test_preflight_and_order():
    """The memory preflight stops the job before any answer; every answer variant runs after training;
    a run's base_facts answers can be merged into a later run only when comparable."""
    import report
    d3 = LLM / "data" / "splits" / "app_help_v3"
    paths = {"train_path": str(d3 / "train.jsonl"), "test_path": str(d3 / "test.jsonl")}
    tmp = pathlib.Path(tempfile.mkdtemp())
    code, st, lines, cfg = run_job(tmp, facts=True, facts_base=True, fake_mode="preflight_oom", batch_size=1,
                                   grad_accum=16, **paths)
    check(code == 1 and st.get("stage") == "preflight_failed" and "PREFLIGHT" in str(st.get("error"))
          and "BATCH_SIZE = 1" in str(st.get("error")), f"preflight failure is a clear stop: {st.get('error')}")
    check(not (tmp / "run" / "answers.jsonl").exists() and not (tmp / "adapter" / "adapter_config.json").exists(),
          "nothing answered or trained before the preflight failed")
    check(st["preflight"]["train_batch"] == 1 and st["preflight"]["train_tokens"] > 0
          and st["preflight"]["generate_prompts"] == cfg["eval_batch_size"], f"preflight sizes: {st['preflight']}")
    shutil.rmtree(tmp)
    tmp = pathlib.Path(tempfile.mkdtemp())
    code, st, lines, cfg = run_job(tmp, facts=True, facts_base=True, batch_size=1, grad_accum=16, **paths)
    order = []
    for a in split.read_jsonl(tmp / "run" / "answers.jsonl"):
        if not order or order[-1] != a["model"]:
            order.append(a["model"])
    pre_i = next(i for i, l in enumerate(lines) if "preflight ok" in l)
    check(code == 0 and order == ["tuned_facts", "tuned", "base_facts"] and st["preflight"]["ok"]
          and list(st["timings"]).index("train") < list(st["timings"]).index("base_facts_answers"),
          f"answers after training, tuned first, base last ({order}; {list(st['timings'])})")
    check(pre_i < next(i for i, l in enumerate(lines) if l.startswith("job done")), "preflight before everything")
    shutil.rmtree(tmp)
    # the real code path: preflight before training, answers after it (source order; no torch on the Mac)
    src = (FT / "train_job.py").read_text(encoding="utf-8")
    hf = src[src.index("def run_hf"):src.index("def run_rag_eval")]
    check(hf.index("preflight_generate") < hf.index("get_peft_model(") < hf.index("preflight_train_step")
          < hf.index("trainer.train()") < hf.index("answer_all(generate"), "run_hf: preflights, then train, then answers")
    check("eval_budget_s" not in hf and "disable_adapter()" in hf and 'os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF"'
          in src[:src.index("import time")], "base answers with the adapter off; allocator setting before torch")
    # merge-answers: an earlier run's base_facts into a new run without them (both on the current split), and a run
    # made with an older lookup (different fact sections) is refused
    sett = {"mode": "FULL", "split": "app_help_v3", "max_new_tokens": 400, "repetition_penalty": 1.1,
            "no_repeat_ngram_size": 24, "seed": 20261215, "facts": True}
    runs = {}
    for tag, fb in (("old", True), ("new", False)):
        d = pathlib.Path(tempfile.mkdtemp())
        code, st, lines, cfg = run_job(d, facts=True, facts_base=fb, batch_size=1, grad_accum=16, n_eval=None, **paths)
        report.build(cfg["out_dir"], paths["test_path"], dict(sett, facts_base=fb))
        runs[tag] = (d, pathlib.Path(cfg["out_dir"]))
    check("base_facts" in split.read_jsonl(runs["old"][1] / "eval.jsonl")[0]["answers"], "the fake run answered base_facts")
    out = runs["new"][0] / "merged"
    s = report.merge_answers(runs["new"][1], runs["old"][1], ["base_facts"], paths["test_path"], out)
    rows = split.read_jsonl(out / "eval.jsonl")
    check(set(s["pass_rates"]) == {"base_facts", "tuned", "tuned_facts"} and s["pass_rates"]["base_facts"]["answers"] == 109
          and all(r["answers"]["base_facts"]["text"] for r in rows) and s["answers_merged_from"]["tags"] == ["base_facts"],
          f"merge-answers: base_facts merged ({list(s['pass_rates'])})")
    sj = runs["new"][1] / "summary.json"
    sm = json.loads(sj.read_text())
    sj.write_text(json.dumps(dict(sm, generation=dict(sm["generation"], max_new_tokens=300))))
    try:
        report.merge_answers(runs["new"][1], runs["old"][1], ["base_facts"], paths["test_path"], runs["new"][0] / "m2")
        check(False, "merge-answers refuses different generation settings")
    except SystemExit as e:
        check("NOT COMPARABLE" in str(e) and "generation" in str(e), "merge-answers refuses different generation settings")
    sj.write_text(json.dumps(sm))
    real = LLM / "finetune" / "facts_run"
    if (real / "eval.jsonl").exists():
        sm2 = dict(sm, model_id=json.loads((real / "summary.json").read_text())["model_id"],
                   generation=json.loads((real / "summary.json").read_text())["generation"])
        sj.write_text(json.dumps(sm2))
        try:
            report.merge_answers(runs["new"][1], real, ["base_facts"], paths["test_path"], runs["new"][0] / "m3")
            check(False, "merge-answers refuses a run made with an older lookup")
        except SystemExit as e:
            check("fact sections differ" in str(e), f"merge-answers refuses a run made with an older lookup: {str(e)[:200]}")
    for d, _ in runs.values():
        shutil.rmtree(d)


# question id -> section titles (any one) its answer needs, from the fact audits: the RAG_EVAL audit's retrieval
# misses (wallet_vouchers-00088 is still a miss and is left out) and the 2026-12-16 audit's 7 misses
RETRIEVAL_TARGETS = {
    "classes-00037": ["When a student leaves a class", "Classes and join codes"],
    "exam_results-00030": ["Result visibility and release"],
    "exam_types-00057": ["8. Scoring"],
    "habits_xp-00012": ["How a parent"],
    "habits_xp-00092": ["XP ledger", "Rules and numbers"],
    "habits_xp-00106": ["Rules and numbers", "streak"],
    "habits_xp-00119": ["Habits"],
    "leagues_rewards-00043": ["Leagues"],
    "login_pin-00086": ["family gate"],
    "social-00067": ["eaderboard"],
    "unknown_feature-00045": ["Messages › 11. What the app does NOT do"],
    "unknown_feature-00084": ["Screen time"],
    "unknown_feature-00087": ["Messages › 2", "Social"],
    "wallet_vouchers-00055": ["Wallet", "onation"],
    "exam_panel-00069": ["İmtahan paneli entry"],
    "exam_times-00064": ["Time limit and deadline"],
    "exam_types-00063": ["8. Scoring"],
    "gaps_not_do-00075": ["Lesson history with pictures"],
    "gaps_unknown-00023": ["Live lessons › What the app does NOT do"],
    "parent_dashboard-00015": ["/analitika"],
    "parent_dashboard-00073": ["/analitika"],
}


def test_fact_audit():
    tmp = pathlib.Path(tempfile.mkdtemp())
    d = LLM / "data" / "splits" / "app_help_v3"
    allit = chat.eval_items(split.read_jsonl(d / "test.jsonl"))
    items = [it for it in allit if "gaps_" not in it["category"]][:10] + [it for it in allit if "gaps_" in it["category"]][:2]
    ev = tmp / "eval.jsonl"
    split.write_jsonl(ev, [{"id": it["id"], "category": it["category"], "audience": it["audience"],
                            "context": it["context"], "reference": it["reference"],
                            "answers": {m: {"text": f"cavab {m}", "errors": []}
                                        for m in ("base", "base_facts", "tuned", "tuned_facts")}} for it in items])
    old = tmp / "old_audit.jsonl"
    split.write_jsonl(old, [{"id": it["id"], "model": "tuned", "verdict": "minor"} for it in items[:5]])
    run = lambda *a: subprocess.run([sys.executable, "-I", "-B", str(FT / "fact_audit.py"), *map(str, a)],  # noqa: E731
                                    capture_output=True, text=True)
    r = run("prepare", ev, "--out", tmp / "a", "--calibrate", ev, "--calib-from", old, "--calib-n", 3)
    check(r.returncode == 0, f"fact_audit prepare: {r.stderr[-400:]}")
    areas = sorted(p.name[6] for p in (tmp / "a").glob("input_*.jsonl"))
    check("D" in areas and all(x["category"].split(".")[-1].startswith("gaps_")
                               for x in split.read_jsonl(tmp / "a" / "input_D.jsonl")), f"gaps go to area D: {areas}")
    check("says_no=" in (tmp / "a" / "BRIEF_D.md").read_text() and "This area" not in (tmp / "a" / f"BRIEF_{areas[0]}.md").read_text(),
          "area D's brief has the gaps rubric, the others don't")
    inputs = [x for a in areas for x in split.read_jsonl(tmp / "a" / f"input_{a}.jsonl")]
    check(len(inputs) == 12 * 4 + 3, f"every variant once plus calibration: {len(inputs)}")
    check(not any("tuned" in json.dumps({k: v for k, v in x.items() if k != "answer"}) for x in inputs),
          "items don't say which variant they are")
    check(all(x["conversation_before_answer"][0]["role"] == "user" for x in inputs), "no system prompt (or facts) shown")
    for a in areas:
        rows = split.read_jsonl(tmp / "a" / f"input_{a}.jsonl")
        split.write_jsonl(tmp / "a" / f"out_{a}.jsonl", [{"key": x["key"], "verdict": "correct", "language": "clean"}
                                                         for x in rows[: len(rows) - (1 if a == "D" else 0)]])
    r = run("merge", tmp / "a", "--out", tmp / "fa.jsonl")
    check(r.returncode != 0 and "not judged" in r.stderr, "merge refuses an incomplete audit")
    rows = split.read_jsonl(tmp / "a" / "input_D.jsonl")
    split.write_jsonl(tmp / "a" / "out_D.jsonl", [{"key": x["key"], "verdict": "correct", "language": "clean"}
                                                  for x in rows])
    r = run("merge", tmp / "a", "--out", tmp / "fa.jsonl")
    check(r.returncode == 0 and "tuned_facts" in r.stdout and "calibration (3" in r.stdout, f"merge: {r.stderr[-300:]}")
    merged = split.read_jsonl(tmp / "fa.jsonl")
    check(len(merged) == 51 and {m["model"] for m in merged} >= {"base", "tuned_facts", "calibration_tuned"},
          "merged audit maps the keys back to variants")
    shutil.rmtree(tmp)


def write_cfg(tmp, **kw):
    d = LLM / "data" / "splits" / "app_help_v1"
    cfg = {"backend": "fake", "mode": "SMOKE", "model_id": "Qwen/Qwen3-4B", "train_path": str(d / "train.jsonl"),
           "test_path": str(d / "test.jsonl"), "out_dir": str(tmp / "run"), "status_path": str(tmp / "run/status.json"),
           "adapter_dir": str(tmp / "adapter"), "seed": 1, "val_fraction": 0.05, "n_eval": 5, "max_len_cap": 4096,
           "eval_batch_size": 4, "batch_size": 2, "grad_accum": 8, "epochs": 3, "max_steps": 8, "lora_r": 16,
           "deadline": time.time() + 600, "train_deadline": time.time() + 600, "fake_step_s": 0.01,
           "repetition_penalty": 1.1, "no_repeat_ngram_size": 24, "max_new_tokens": 400}
    cfg.update(kw)
    p = tmp / "job.json"
    p.write_text(json.dumps(cfg))
    return p, cfg


def run_job(tmp, hard_stop_s=120, **kw):
    p, cfg = write_cfg(tmp, **kw)
    log = tmp / "train.log"
    log.write_text("")
    lines = []
    pid = jobctl.launch(sys.executable, str(FT / "train_job.py"), str(p), str(log), dict(os.environ), str(tmp))
    code, st = jobctl.follow(pid, str(log), cfg["status_path"], hard_stop=time.time() + hard_stop_s,
                             heartbeat_s=1, grace_s=3, poll_s=0.3, out=lines.append)
    check(not jobctl.job_members(pid), "no job process left behind")
    return code, st, lines, cfg


def test_job_and_poll():
    import report
    tmp = pathlib.Path(tempfile.mkdtemp())
    code, st, lines, cfg = run_job(tmp, fake_step_s=0.3)
    check(code == 0 and st.get("stage") == "done", f"fake job ok: {st}")
    check(any(l.startswith("model ready") for l in lines) and any(l.startswith("job done") for l in lines), "our lines printed")
    check(any(l.startswith("...") for l in lines), "heartbeat printed")
    s = report.build(cfg["out_dir"], cfg["test_path"])
    check(s["questions"] == 5 and set(s["pass_rates"]) == {"base", "tuned"}, "report: 5 questions, both models")
    check((s.get("generation") or {}).get("repetition_penalty") == 1.1
          and s["generation"].get("no_repeat_ngram_size") == 24, f"generation settings recorded: {s.get('generation')}")
    check(len(s["train_loss"]) == 8 and s["eval_loss"], "report: loss curve and eval loss")
    check(s["reference_pass"]["passed"] == 5, "reference answers pass the checks")
    for f in ("eval.jsonl", "summary.json", "compare.html"):
        check((tmp / "run" / f).exists(), f"{f} written")
    check((tmp / "adapter" / "adapter_config.json").exists(), "adapter written")
    for mode, stage, want_code in (("crash", "error", 1), ("load_fail", "load_failed", 3), ("nan", "nan_loss", 1)):
        t = pathlib.Path(tempfile.mkdtemp())
        code, st, lines, cfg = run_job(t, fake_mode=mode)
        check(code == want_code and st.get("stage") == stage, f"{mode}: code {code}, stage {st.get('stage')}")
        if mode == "crash":
            check(any("Traceback" in l or "RuntimeError" in l for l in lines), "crash traceback shown")
            s = report.build(cfg["out_dir"], cfg["test_path"])
            check(s["questions"] == 0 and not s["pass_rates"] and (pathlib.Path(cfg["out_dir"]) / "summary.json").exists(),
                  "a report is still written after a crash in training (no answers yet: they come after training)")
        shutil.rmtree(t)
    t = pathlib.Path(tempfile.mkdtemp())
    t0 = time.time()
    code, st, lines, cfg = run_job(t, hard_stop_s=6, fake_mode="hang")
    check(code == 1 and st.get("stage") == "time_limit" and time.time() - t0 < 30, f"hang stopped at the hard limit: {st}")
    shutil.rmtree(t)
    # leak refusal
    t = pathlib.Path(tempfile.mkdtemp())
    d = LLM / "data" / "splits" / "app_help_v1"
    bad_train = t / "train.jsonl"
    rows = split.read_jsonl(d / "train.jsonl")[:20] + [dict(split.read_jsonl(d / "test.jsonl")[0], split="train")]
    split.write_jsonl(bad_train, rows)
    code, st, lines, cfg = run_job(t, train_path=str(bad_train))
    check(code == 1 and "REFUSING" in str(st.get("error")), f"test record in train refused: {st}")
    shutil.rmtree(t)
    shutil.rmtree(tmp)


def build_bundle(tmp):
    out = tmp / "bundle.zip"
    r = subprocess.run([sys.executable, "-I", "-B", str(FT / "prep.py"), "bundle", "--out", str(out)],
                       capture_output=True, text=True)
    check(r.returncode == 0, f"prep.py bundle: {r.stderr[-500:]}")
    return out


def run_notebook(nb, subs, expect_exit=False):
    """Runs every code cell in one namespace (like a kernel) with the given text substitutions."""
    g = {"__name__": "__main__"}
    out_lines = []
    real_print = print
    for cell in nb["cells"]:
        if cell["cell_type"] != "code":
            continue
        src = "".join(cell["source"])
        for a, b in subs.items():
            if a in src:
                src = src.replace(a, b)
        g["print"] = lambda *a, **k: out_lines.append(" ".join(map(str, a)))
        try:
            exec(compile(src, "<cell>", "exec"), g)
        except SystemExit as e:
            g["_exit"] = e
            if not expect_exit:
                check(False, f"notebook cell stopped: {e}")
            break
        finally:
            g["print"] = real_print
    if expect_exit:
        check("_exit" in g, "notebook stopped as expected")
    return g, "\n".join(out_lines)


def test_bundle_and_notebook():
    tmp = pathlib.Path(tempfile.mkdtemp())
    z = build_bundle(tmp)
    names = zipfile.ZipFile(z).namelist()
    check(not any(n.endswith(("gold.jsonl", "example.jsonl")) for n in names), "no gold/example in the bundle")
    check("llm/data/splits/app_help_v1/test.jsonl" in names and "llm/scripts/validate_data.py" in names,
          "bundle has the split and the validator")
    check(not any("drafts" in n for n in names), "bundle has no drafts")
    sheets = [n for n in names if n.startswith("llm/knowledge/")]
    check(len(sheets) == 9 and "llm/finetune/simart_ft/retrieve.py" in names, f"bundle has the fact sheets: {sheets}")
    zf = zipfile.ZipFile(z)
    stxt = "".join(zf.read(n).decode("utf-8") for n in sheets)
    check(not any(x in stxt for x in ("Sample questions", "CLAUDE.md", "/admin", "/muellim", ".tsx", "Teacher panel")),
          "bundled sheets leave out the excluded sections")
    z2 = build_bundle(pathlib.Path(tempfile.mkdtemp()))
    check(z.read_bytes() == z2.read_bytes(), "bundle is reproducible")
    # the whole notebook with the fake backend, bundle as a zip under a fake /kaggle/input
    inp, work, scratch = tmp / "input" / "simart-finetune-bundle", tmp / "working", tmp / "scratch"
    inp.mkdir(parents=True)
    shutil.copy(z, inp / "simart-finetune-bundle.zip")
    nb = json.loads((LLM / "notebooks" / "finetune.ipynb").read_text(encoding="utf-8"))
    subs = {'BACKEND = "hf"': 'BACKEND = "fake"', 'WORK = "/kaggle/working"': f'WORK = "{work}"',
            'INPUT_ROOT = "/kaggle/input"': f'INPUT_ROOT = "{tmp / "input"}"',
            'SCRATCH = "/tmp/simart"': f'SCRATCH = "{scratch}"'}
    g, text = run_notebook(nb, subs)
    check(g.get("CODE") == 0, f"notebook job ok: {g.get('STATUS')}")
    summ = json.loads((work / "run" / "summary.json").read_text())
    check(summ["settings"].get("repetition_penalty") == 1.1 and summ["generation"].get("no_repeat_ngram_size") == 24,
          "notebook defaults reach the job and summary.json")
    for f in ("run/compare.html", "run/eval.jsonl", "run/summary.json", "simart-lora-adapter.zip", "logs/train.log"):
        check((work / f).exists(), f"notebook wrote {f}")
    check("no overlap" in text and "passed" in text, "notebook printed the split check and pass rates")
    azip = zipfile.ZipFile(work / "simart-lora-adapter.zip").namelist()
    check(all(n.startswith("simart-lora-adapter/") for n in azip) and any(n.endswith("adapter_config.json") for n in azip),
          "adapter zip holds the adapter only")
    # RAG_EVAL: the FULL-like run's adapter zip as an input next to the bundle (Add Input -> Your Work -> Notebooks)
    nb_out = tmp / "input" / "simart-finetune-full-output"
    nb_out.mkdir()
    shutil.copy(work / "simart-lora-adapter.zip", nb_out / "simart-lora-adapter.zip")
    work2, scratch2 = tmp / "working2", tmp / "scratch2"
    subs2 = dict(subs, **{'MODE = "SMOKE"': 'MODE = "RAG_EVAL"', 'WORK = "/kaggle/working"': f'WORK = "{work2}"',
                          'SCRATCH = "/tmp/simart"': f'SCRATCH = "{scratch2}"'})
    g2, text2 = run_notebook(nb, subs2)
    check(g2.get("CODE") == 0, f"RAG_EVAL notebook job ok: {g2.get('STATUS')}")
    summ2 = json.loads((work2 / "run" / "summary.json").read_text())
    check(list(summ2["pass_rates"]) == ["base", "base_facts", "tuned", "tuned_facts"]
          and summ2["questions"] == 95, f"RAG_EVAL summary: {list(summ2['pass_rates'])}, {summ2['questions']}")
    check(summ2["settings"].get("rag_k") == 3 and summ2["adapter"]["base_model"] == "Qwen/Qwen3-4B",
          "RAG settings and the adapter reach summary.json")
    check("adapter unzipped from" in text2 and "retrieval:" in text2, "notebook found the adapter zip, printed retrieval")
    check(not (work2 / "simart-lora-adapter.zip").exists(), "RAG_EVAL writes no new adapter")
    # without the adapter input: a clear stop
    shutil.rmtree(nb_out)
    shutil.rmtree(scratch2)
    g3, text3 = run_notebook(nb, dict(subs2, **{f'WORK = "{work2}"': f'WORK = "{tmp / "working3"}"'}), expect_exit=True)
    check("Add Input" in str(g3.get("_exit")), f"missing adapter explained: {g3.get('_exit')}")
    # FACTS: the default split app_help_v4 exists only after the gaps2 review; without it, a clear stop
    has_v4 = (LLM / "data" / "splits" / "app_help_v4" / "split.json").exists()
    work4, scratch4 = tmp / "working4", tmp / "scratch4"
    subs4 = dict(subs, **{"FACTS = False": "FACTS = True", 'WORK = "/kaggle/working"': f'WORK = "{work4}"',
                          'SCRATCH = "/tmp/simart"': f'SCRATCH = "{scratch4}"'})
    if not has_v4:
        g5, _ = run_notebook(nb, subs4, expect_exit=True)
        check("app_help_v4" in str(g5.get("_exit")) and "app_help_v3" in str(g5.get("_exit")),
              f"no v4 in the bundle: explained ({str(g5.get('_exit'))[:120]})")
        shutil.rmtree(work4, ignore_errors=True)
        shutil.rmtree(scratch4, ignore_errors=True)
    # FACTS: SMOKE on app_help_v3 (same bundle), 2 epochs by default with facts
    subs4['FACTS_SPLIT = "app_help_v4"'] = 'FACTS_SPLIT = "app_help_v3"'
    g4, text4 = run_notebook(nb, subs4)
    check(g4.get("CODE") == 0, f"FACTS notebook job ok: {g4.get('STATUS')}")
    summ4 = json.loads((work4 / "run" / "summary.json").read_text())
    check(list(summ4["pass_rates"]) == ["tuned", "tuned_facts"] and summ4["settings"].get("split") == "app_help_v3"
          and summ4["settings"]["batch_size"] == 1 and summ4["settings"]["grad_accum"] == 16
          and summ4["settings"].get("answer_loss") is True and summ4["retrieval_check"]["different"] == 0
          and summ4["settings"]["epochs"] == 2 and g4.get("TIME_BUDGET_HOURS") == 0.75
          and (summ4.get("preflight") or {}).get("ok"),
          f"FACTS summary: {list(summ4['pass_rates'])}, {summ4['settings']}, {summ4.get('retrieval_check')}")
    check("facts split app_help_v3" in text4 and (work4 / "simart-lora-adapter.zip").exists(),
          "FACTS notebook found the facts split and wrote an adapter")
    # the experimental model is refused unless allowed
    settings = "".join(next(c for c in nb["cells"] if c["cell_type"] == "code")["source"])
    try:
        exec(compile(settings.replace('MODEL = "qwen3-4b"', 'MODEL = "qwen3.5-4b"'), "<cell>", "exec"),
             {"print": lambda *a, **k: None})
        check(False, "qwen3.5-4b refused without ALLOW_EXPERIMENTAL")
    except SystemExit:
        pass
    shutil.rmtree(tmp)


if __name__ == "__main__":
    for t in (test_split, test_real_split_files, test_masking, test_checks_and_html, test_repetition, test_rescore,
              test_retrieval, test_job_and_poll, test_rag_job, test_facts_split_and_job, test_preflight_and_order,
              test_fact_audit,
              test_bundle_and_notebook):
        print("--", t.__name__)
        t()
    if FAILS:
        print(f"\n{len(FAILS)} CHECK(S) FAILED")
        sys.exit(1)
    print("\nALL CHECKS PASSED")
