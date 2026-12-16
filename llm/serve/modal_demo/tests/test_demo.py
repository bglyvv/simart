#!/usr/bin/env python3
"""Mac-only checks for the Modal tester page: no GPU, no Modal account, no torch or FastAPI.

  python3 -I -B llm/serve/modal_demo/tests/test_demo.py

Covers: the fact sheets shipped to Modal index exactly like the repo's and match the adapter's retrieval;
the page's messages are byte for byte the training run's test prompts (all 118 app_help_v4 questions); the
loop guard and its two fallback answers (copied from reviewed data); the feedback record format and the
masking of e-mails and phone numbers; the rate limits; the whole request path with a fake model, through
the feedback export (JSONL and XLSX); the Modal settings (imported with a stand-in for the modal package);
and the page itself.
"""
import importlib
import json
import pathlib
import re
import sys
import tempfile
import types

DEMO = pathlib.Path(__file__).resolve().parents[1]
LLM = DEMO.parent.parent
sys.path.insert(0, str(DEMO))
sys.path.insert(0, str(LLM / "generation"))

import demo_core  # noqa: E402
import export_feedback  # noqa: E402
from simart_ft import retrieve  # noqa: E402
from simart_ft.chat import eval_items  # noqa: E402
from simart_ft.split import read_jsonl  # noqa: E402
from simart_gen import xlsx_lite  # noqa: E402

FAILS = []
SPLIT = LLM / "data" / "splits" / demo_core.FACTS_SPLIT


def check(cond, msg):
    if not cond:
        FAILS.append(msg)
        print("FAIL:", msg)


def sections_signature(sections):
    return [(s.title, s.text) for s in retrieve.kept_sections(sections)]


def test_knowledge_bundle(tmp):
    out = tmp / "knowledge"
    sha = demo_core.build_knowledge(out)
    want = json.loads((SPLIT / "split.json").read_text(encoding="utf-8"))["facts"]["retrieval_sha256"]
    check(sha == want, "retrieval sha differs from the adapter's split")
    check(sorted(p.name for p in out.glob("*.md")) == sorted(p.name for p in retrieve.KNOWLEDGE_DIR.glob("*.md")),
          "the bundle doesn't hold every sheet")
    repo = sections_signature(retrieve.load_sections())
    shipped = sections_signature(retrieve.load_sections(out))
    check(repo == shipped, f"the shipped sheets index differently ({len(repo)} vs {len(shipped)} sections)")
    joined = "\n".join((out / n).read_text(encoding="utf-8") for n in sorted(p.name for p in out.glob("*.md")))
    check(not re.search(r"\.tsx\b|internal/[a-z]+/", joined), "code references left in the shipped sheets")
    return out


def test_prompts_match_training(shipped):
    """The page builds exactly the prompt the test answers were generated from, for all 118 questions,
    with the repo's sheets and with the copies shipped to Modal."""
    items = eval_items(read_jsonl(SPLIT / "test.jsonl"))
    check(len(items) == 118, f"expected 118 test questions, got {len(items)}")
    run3 = {r["id"]: r["sections"] for r in read_jsonl(LLM / "finetune" / "facts_run3" / "run" / "retrieval.jsonl")}
    for ix_name, ix in (("repo", retrieve.Index()), ("shipped", retrieve.Index(retrieve.load_sections(shipped)))):
        same = same_secs = 0
        for it in items:
            ctx = it["context"]
            secs, msgs = demo_core.build_messages(ix, it["audience"], ctx[-1]["content"], ctx[1:-1])
            same += msgs == ctx
            same_secs += [s.title for s in secs] == run3.get(it["id"])
        check(same == len(items), f"{ix_name}: {len(items) - same} prompts differ from the training test prompts")
        check(same_secs == len(items), f"{ix_name}: {len(items) - same_secs} section lists differ from facts_run3")
    # the canonical prompts per audience
    check(demo_core.system_prompt("child_9_11").count("9–11 yaş") >= 1, "child prompt has no age band")
    check(demo_core.system_prompt("parent").startswith("Sən SİMART ailə tətbiqinin yardım"), "parent prompt")
    check(demo_core.GENERATION == {"do_sample": False, "repetition_penalty": 1.1, "no_repeat_ngram_size": 24,
                                   "max_new_tokens": 400}, "generation settings differ from the eval")
    summ = json.loads((LLM / "finetune" / "facts_run3" / "run" / "summary.json").read_text(encoding="utf-8"))
    check(all(summ["generation"][k] == v for k, v in demo_core.GENERATION.items()),
          "generation settings differ from facts_run3's summary.json")


def test_guard():
    reviewed = [r for r in read_jsonl(LLM / "data" / "drafts" / "gaps2" / "reviewed.jsonl")
                if r["review"]["status"] in ("approved", "edited")]
    answers = {(r["audience"] == "parent", r["messages"][-1]["content"]) for r in reviewed}
    check((True, demo_core.FALLBACK["parent"]) in answers, "parent fallback isn't a reviewed parent answer")
    check((False, demo_core.FALLBACK["child"]) in answers, "child fallback isn't a reviewed child answer")
    check("«Əlaqə»" in demo_core.FALLBACK["parent"] and "Valideyn" in demo_core.FALLBACK["child"], "fallback routes")

    ok = "«Tənzimləmələr» səhifəsində «Siniflər və imtahanlar» kartını açın."
    text, why = demo_core.guard(ok, "stop", "parent")
    check(text == ok and not why, "a normal answer was replaced")
    loop = "SİMART ABŞ, Kanada, İspaniya, İtaliya, " + "Kanada, İspaniya, İtaliya, Almaniya, " * 4
    text, why = demo_core.guard(loop, "stop", "parent")
    check(text == demo_core.FALLBACK["parent"] and why and why[0].startswith("repetition"), "loop not caught")
    text, why = demo_core.guard("Uzun cavab", "length", "child_6_8")
    check(text == demo_core.FALLBACK["child"] and "stopped at the token limit" in why, "token limit not caught")
    for bad in ("", "  ", "<think>x</think> cavab"):
        check(demo_core.guard(bad, "stop", "child_12_14")[1], f"bad answer not caught: {bad!r}")
    # the 3 answers facts_run3's automatic checks failed: only the loop must trip the guard
    ans = {r["id"]: r for r in read_jsonl(LLM / "finetune" / "facts_run3" / "run" / "answers.jsonl")
           if r["model"] == "tuned_facts"}
    fired = sorted(i for i, r in ans.items() if demo_core.guard(r["text"], r["finish_reason"], "parent")[1])
    check(fired == ["gen-app_help.gaps2_unknown-00044"], f"guard on run3's test answers: {fired}")


def test_records():
    class S:
        title = "Exams › 7. Taking an exam"
    rec = demo_core.exchange_record("parent", "Mənim nömrəm +994 50 123 45 67, e-poçt ana@mail.az. Necə?", [], None,
                                    [S()], "cavab", [], "cavab", "stop", 4.321, clock=lambda: 1_800_000_000)
    check(tuple(rec) == demo_core.EXCHANGE_FIELDS, "exchange fields")
    check("+994" not in rec["question"] and "ana@mail.az" not in rec["question"] and "[silindi]" in rec["question"],
          f"personal data not masked: {rec['question']}")
    check(rec["raw_answer"] is None and rec["guard_fired"] is False, "raw answer kept without a guard")
    check(rec["timestamp"] == "2027-01-15T08:00:00+00:00", f"timestamp {rec['timestamp']}")
    banned = {"ip", "session", "user", "user_agent", "email", "name"}
    check(not banned & set(rec), "identifiers in the record")
    check("10 sual, 2026" in demo_core.mask_personal("10 sual, 2026"), "short numbers masked")
    r = demo_core.rating_record(rec["id"], "down", "Səhv. Zəng: 0501234567", clock=lambda: 1_800_000_060)
    check(tuple(r) == demo_core.RATING_FIELDS and "0501234567" not in r["comment"], "rating record")
    for bad in (("x", "up"), (rec["id"], "meh")):
        try:
            demo_core.rating_record(*bad)
            check(False, f"bad rating accepted: {bad}")
        except ValueError:
            pass


def test_rate_limits():
    t = [1000.0]
    lim = demo_core.RateLimiter(per_session_per_min=2, global_per_min=3, per_day=4, clock=lambda: t[0])
    check([lim.check("a"), lim.check("a"), lim.check("a")] == [None, None, "session"], "per-session limit")
    check([lim.check("b"), lim.check("c")] == [None, "global"], "global limit")
    t[0] += 61
    check(lim.check("c") is None and lim.check("d") == "day", "daily cap")
    t[0] += 86400
    check(lim.check("d") is None, "daily cap resets the next day")
    check(len(lim.sessions) == 1, "old sessions are forgotten")


def test_request_path(tmp):
    """The whole request with a fake model, as the web endpoints call it, then the export."""
    store_dir = tmp / "volume" / "feedback"
    commits = []
    store = demo_core.FeedbackStore(store_dir, commit=lambda: commits.append(1))
    calls = []

    def fake_generate(messages):
        calls.append(messages)
        q = messages[-1]["content"]
        if "dövr" in q:
            return "olur olur olur olur", "stop", 3.0
        return "SAXTA cavab (fake backend), yoxlama üçündür.", "stop", 2.5

    logs = []
    svc = demo_core.Service(fake_generate, store, log=logs.append)
    st, out = svc.ask("parent", "Uşağım sinifdən necə çıxır?", [], "s1")
    check(st == 200 and not out["guard_fired"] and out["answer"].startswith("SAXTA"), f"ask: {st} {out}")
    sys_msg = calls[0][0]["content"]
    check(retrieve.FACTS_OPEN in sys_msg and retrieve.FACTS_RULES["parent"] in sys_msg, "facts block missing")
    hist = [{"role": "user", "content": "Uşağım sinifdən necə çıxır?"}, {"role": "assistant", "content": out["answer"]}]
    st, out2 = svc.ask("parent", "Bəs dövr?", hist, "s1", previous_id=out["id"])
    check(st == 200 and out2["guard_fired"] and out2["answer"] == demo_core.FALLBACK["parent"], "guard in the path")
    check(any("loop guard fired" in x for x in logs), "guard not logged")
    check(len(calls[1]) == 4 and calls[1][1]["role"] == "user", "history not passed on")
    check(svc.ask("child_6_8", "", [], "s2")[0] == 400, "empty question accepted")
    check(svc.ask("teacher", "Salam", [], "s2")[0] == 400, "unknown audience accepted")
    check(svc.ask("parent", "x" * 501, [], "s2")[0] == 400, "long question accepted")
    check(svc.ask("parent", "Salam", [{"role": "system", "content": "x"}], "s2")[0] == 400, "system turn accepted")
    check(svc.rate(out["id"], "up", "Yaxşı")[0] == 200, "rating")
    check(svc.rate(out2["id"], "down", "")[0] == 200, "second rating")
    check(svc.rate(out2["id"], "up", "fikrimi dəyişdim")[0] == 200, "re-rating")
    check(svc.rate("0" * 32, "up")[0] == 404, "rating an unknown exchange")
    check(len(commits) == 5, f"volume commits: {len(commits)}")
    for _ in range(6):
        svc.ask("child_9_11", "Oyun", [], "s3")
    check(svc.ask("child_9_11", "Oyun", [], "s3") == (429, {"error": "rate_session"}), "rate limit in the path")

    rows = export_feedback.main([str(tmp / "volume"), "--out", str(tmp / "fb.jsonl"), "--xlsx", str(tmp / "fb.xlsx")])
    by = {r["id"]: r for r in rows}
    check(by[out["id"]]["rating"] == "up" and by[out["id"]]["comment"] == "Yaxşı", "export rating")
    check(by[out2["id"]]["rating"] == "up" and by[out2["id"]]["previous_id"] == out["id"], "re-rating / previous id")
    check(by[out2["id"]]["raw_answer"] == "olur olur olur olur", "raw answer of a guarded reply")
    check(by[out["id"]]["sections"] and all(isinstance(s, str) for s in by[out["id"]]["sections"]), "sections")
    sheet = xlsx_lite.read(tmp / "fb.xlsx")
    check(len(sheet) >= len(rows), f"xlsx rows: {len(sheet)}")
    raw = (tmp / "fb.jsonl").read_text(encoding="utf-8")
    check("s1" not in re.findall(r'"[a-z_]+": "(s\d)"', raw), "session key in the log")
    check(not list(store_dir.glob("*/*.tmp")), "temporary files left")


# ------------------------------------------------------------------ Modal settings, with a stand-in package
class _Rec:
    def __init__(self, *a, **k):
        self.a, self.k = a, k


def fake_modal():
    m = types.ModuleType("modal")
    m.calls = {"cls": [], "function": [], "concurrent": [], "local_files": []}

    class Image:
        def __getattr__(self, name):
            def f(*a, **k):
                if name.startswith("add_local"):
                    m.calls["local_files"].append(a)
                return self
            return f

        @classmethod
        def debian_slim(cls, **k):
            return cls()

    class App:
        def __init__(self, name):
            self.name = name

        def cls(self, **k):
            m.calls["cls"].append(k)
            return lambda c: c

        def function(self, **k):
            m.calls["function"].append(k)
            return lambda f: f

        def local_entrypoint(self, **k):
            return lambda f: f

    def deco(*a, **k):
        return lambda f: f

    def concurrent(**k):
        m.calls["concurrent"].append(k)
        return lambda f: f

    m.Image, m.App = Image, App
    m.is_local = lambda: True
    m.Volume = types.SimpleNamespace(from_name=lambda *a, **k: _Rec(*a, **k))
    m.Secret = types.SimpleNamespace(from_name=lambda *a, **k: _Rec(*a, **k))
    m.Dict = types.SimpleNamespace(from_name=lambda *a, **k: _Rec(*a, **k))
    m.parameter = lambda **k: k.get("default")
    m.enter = m.method = m.asgi_app = deco
    m.concurrent = concurrent
    return m


def test_modal_settings():
    fake = fake_modal()
    sys.modules["modal"] = fake
    try:
        app = importlib.import_module("modal_app")
    finally:
        del sys.modules["modal"]
    gpu = fake.calls["cls"][0]
    check(gpu["gpu"] in ("T4", "L4") and gpu["min_containers"] == 0 and gpu["max_containers"] == 1,
          f"GPU scaling: {gpu}")
    check(gpu["scaledown_window"] <= 300, "GPU scale-down window too long")
    web = fake.calls["function"][0]
    check(web["min_containers"] == 0 and web["max_containers"] == 1 and "gpu" not in web, f"web settings: {web}")
    check(web["secrets"][0].a == (app.SECRET_NAME,), "access-code secret")
    check(fake.calls["concurrent"] == [{"max_inputs": 20}], "web concurrency")
    sent = [str(a[0]) for a in fake.calls["local_files"]]
    check(not any(x.endswith(".zip") or "facts_run" in x or ".env" in x for x in sent), f"adapter or secrets in the image: {sent}")
    check(any(x.endswith("_build/knowledge") for x in sent), "the bundle sheets aren't shipped")
    src = (DEMO / "modal_app.py").read_text(encoding="utf-8")
    check("ANTHROPIC" not in src and not re.search(r"TESTER_CODE\s*=\s*['\"]", src), "a secret in the code")


def test_page():
    html = demo_core.PAGE_FILE.read_text(encoding="utf-8")
    check(not re.search(r"""(src|href)=["']https?://""", html), "the page loads outside resources")
    check("şəxsi məlumat yazmayın" in html and "sınaq" in html, "the test / privacy note")
    for code in ("rate_session", "rate_global", "rate_day", "bad_question"):
        check(f"{code}:" in html, f"no message for {code}")
    check(all(x in html for x in ("👍", "👎", "child_6_8", "child_9_11", "child_12_14", "parent")), "controls")
    check("not training data" in html, "UI copy label")


def main():
    with tempfile.TemporaryDirectory() as d:
        tmp = pathlib.Path(d)
        shipped = test_knowledge_bundle(tmp)
        test_prompts_match_training(shipped)
        test_guard()
        test_records()
        test_rate_limits()
        test_request_path(tmp)
        test_modal_settings()
        test_page()
    print("FAILED" if FAILS else "all demo checks passed", f"({len(FAILS)} failures)")
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
