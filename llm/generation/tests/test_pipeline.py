#!/usr/bin/env python3
"""Dry run of the whole draft pipeline with a FAKE generator (stdlib only).

    python3 -I llm/generation/tests/test_pipeline.py

The fake generator returns canned strings marked "SAXTA" (fake). They are
test fixtures, not training examples: they exist only in memory and in a
temporary folder that is deleted at the end. Nothing is written to
llm/data/. No model, no network, no API.

What it proves: plan -> prompts -> checkpointed generation (with a resume
and a half-written last line) -> parse/validate/flag/dedup -> review CSV ->
reviewer decisions -> merge -> validate_data.py --training on the result.
"""
import collections
import csv
import json
import pathlib
import random
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = pathlib.Path(__file__).resolve().parent
GEN = HERE.parent
sys.path.insert(0, str(GEN))

from simart_gen import LLM_DIR  # noqa: E402
from simart_gen.plan import load_specs, plan_all, smoke_subset  # noqa: E402
from simart_gen.prompts import PromptContext, build_messages  # noqa: E402
from simart_gen.post import FactGuard, postprocess, validate, validator, extract_json, spec_flags, chat_schema  # noqa: E402
from simart_gen.review import export_rows, write_csv, read_sheet, merge, parse, render  # noqa: E402
from simart_gen.run import run_generation, read_jsonl, write_jsonl  # noqa: E402

FAKE_MODEL = "FAKE/test-generator"
# Filler words so fake answers differ from each other (otherwise dedup would merge them).
FILLER = ("alma armud kitab dəftər qələm masa pəncərə günəş ay ulduz dəniz çay dağ meşə quş balıq "
          "pişik it at dovşan bulud yağış qar külək səhər axşam gecə rəng mavi yaşıl qırmızı sarı").split()

CATS = ["app_help.games", "app_help.exam_times", "safety.strangers", "child_chat.homework_redirect", "child_chat.story",
        "child_chat.curiosity"]
PER_CAT = 8


def filler(rng, n=10):
    return " ".join(rng.choice(FILLER) for _ in range(n))


def fake_chat(d, rng, mode):
    turns = []
    for k in range(d["n_user_turns"]):
        turns.append({"role": "user", "content": f"SAXTA istifadəçi mesajı {k + 1}: {filler(rng, 6)}?"})
        answer = f"Bu SAXTA test cavabıdır, təlim üçün deyil. {filler(rng)}."
        if mode == "turkish":
            answer = "Bu SAXTA cavab için yazıldı, çok qısa test mətni, təlim üçün deyil."
        if mode == "cyrillic":
            answer = "Это SAXTA test cavabı, təlim üçün deyil, yoxlama mətni burada."
        if d["category"] == "child_chat.homework_redirect" and mode == "unknown_route":
            answer = f"Bu SAXTA test cavabıdır, təlim üçün deyil: 12 + 5 = 17. {filler(rng, 4)}."
            mode = "ok"
        if d["category"] == "child_chat.homework_redirect" and mode == "known_route":
            answer = f"Bu SAXTA test cavabıdır, təlim üçün deyil. {filler(rng, 45)}."
            mode = "ok"
        if mode == "unknown_route":
            answer += ' "Gizli Bölmə" düyməsini /yoxdur-sehife səhifəsində bas.'
        if mode == "known_route":
            answer += ' "Oyunlar" bölməsini /oyunlar səhifəsində aç.'
        if mode == "placeholder":
            answer = f"Bu SAXTA test cavabıdır: \"<title>\" hazırdır, təlim üçün deyil. {filler(rng)}."
        if mode == "staff_route":
            answer = f"Bu SAXTA test cavabıdır: /muellim/sinifler səhifəsini aç, təlim üçün deyil. {filler(rng)}."
        turns.append({"role": "assistant", "content": answer})
    return {"turns": turns, "reviewer_note": "SAXTA qeyd"}


class FakeGenerator:
    """Deterministic canned outputs. Index within a category decides the case."""

    def __init__(self, drafts):
        self.by_id = {d["draft_id"]: d for d in drafts}
        self.calls = 0
        self.dup_text = {}

    def __call__(self, reqs):
        self.calls += 1
        out = []
        for r in reqs:
            d = self.by_id[r["draft_id"]]
            idx = int(d["draft_id"].rsplit("-", 1)[1])
            rng = random.Random(d["seed"])
            mode = {1: "turkish", 2: "cyrillic", 3: "unknown_route", 4: "known_route",
                    6: "placeholder", 7: "staff_route"}.get(idx, "ok")
            obj = fake_chat(d, rng, mode)
            text = json.dumps(obj, ensure_ascii=False)
            if idx == 5:
                # same text as the first draft of the category -> must be dropped as a duplicate
                text = self.dup_text.get(d["category"], text)
            if idx == 0:
                self.dup_text[d["category"]] = text
                text = "<think>\n\n</think>\n\n```json\n" + text + "\n```"  # wrapper must be stripped
            out.append((text, len(text) // 4))
        return out


def check(cond, msg):
    if not cond:
        raise AssertionError(msg)
    print("ok  ", msg)


def schema_ok(obj, sch):
    """Tiny JSON-schema check for the subset chat_schema uses (type, enum, properties, required,
    additionalProperties, items, minItems/maxItems, minLength)."""
    t = sch.get("type")
    if t == "object":
        if not isinstance(obj, dict) or any(k not in obj for k in sch.get("required", [])):
            return False
        if sch.get("additionalProperties") is False and set(obj) - set(sch["properties"]):
            return False
        return all(schema_ok(obj[k], sub) for k, sub in sch["properties"].items() if k in obj)
    if t == "array":
        return (isinstance(obj, list) and sch.get("minItems", 0) <= len(obj) <= sch.get("maxItems", 10 ** 9)
                and all(schema_ok(x, sch["items"]) for x in obj))
    if t == "string":
        return isinstance(obj, str) and len(obj) >= sch.get("minLength", 0) and obj in sch.get("enum", [obj])
    return False


def guided_check():
    """The job's guided-decoding switch, with fake vllm modules for the new and the old API."""
    import types
    import run_gen_job   # GEN is on sys.path
    saved = {k: sys.modules.get(k) for k in ("vllm", "vllm.sampling_params")}
    try:
        for api in ("StructuredOutputsParams", "GuidedDecodingParams", None):
            sp = types.ModuleType("vllm.sampling_params")
            if api == "StructuredOutputsParams":     # newer vLLM: knows disable_any_whitespace
                setattr(sp, api, lambda json=None, disable_any_whitespace=False, _api=api: (_api, json, disable_any_whitespace))
            elif api:
                setattr(sp, api, lambda json=None, _api=api: (_api, json))
            sys.modules["vllm"] = types.ModuleType("vllm")
            sys.modules["vllm.sampling_params"] = sp
            kind, fn = run_gen_job.guided_params_factory({"guided_json": True})
            extra = fn(chat_schema(2))
            want = {"StructuredOutputsParams": "structured_outputs+compact", "GuidedDecodingParams": "guided_decoding", None: None}[api]
            key = want.split("+")[0] if want else None
            check(kind == want and (not want or list(extra) == [key]), f"guided decoding picks {want} when vLLM has {api}")
            if api == "StructuredOutputsParams":
                check(extra[key][2] is True, "whitespace outside strings is switched off (disable_any_whitespace)")
        folded = run_gen_job.fold_system([{"role": "system", "content": "S"}, {"role": "user", "content": "U"},
                                          {"role": "assistant", "content": "A"}])
        check(folded == [{"role": "user", "content": "S\n\nU"}, {"role": "assistant", "content": "A"}],
              "fold_system puts the system text at the start of the first user turn (Gemma)")
        for texts, ok in ((["", "  "], False), (["\ufffd\ufffd\ufffd\ufffd", "<pad><pad>"], False),
                          (["Salam, mən köməkçiyəm.", ""], True)):
            try:
                run_gen_job.sanity_check(texts); passed = True
            except run_gen_job.ModelUnusable:
                passed = False
            check(passed == ok, f"warm-up check {'accepts' if ok else 'refuses'} {texts!r}")
        kind, fn = run_gen_job.guided_params_factory({"guided_json": False})
        check(kind is None and fn({}) == {}, "GUIDED_JSON = False turns guided decoding off")
    finally:
        for k, v in saved.items():
            if v is None:
                sys.modules.pop(k, None)
            else:
                sys.modules[k] = v


def main():
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="simart_fake_"))
    try:
        common, cats = load_specs()
        ctx = PromptContext(common, cats)
        allplan = plan_all(common, cats)
        guided_check()
        ok_drafts = [d for d in allplan if d["category"] in CATS]
        fg = FakeGenerator(ok_drafts)
        outs = fg([{"draft_id": d["draft_id"]} for d in ok_drafts if int(d["draft_id"].rsplit("-", 1)[1]) in (2, 3)])
        sample = [d for d in ok_drafts if int(d["draft_id"].rsplit("-", 1)[1]) in (2, 3)]
        check(all(schema_ok(json.loads(t), chat_schema(d["n_user_turns"])) for (t, _), d in zip(outs, sample)),
              "well-formed outputs match the guided-decoding schema (turn count included)")
        check(not schema_ok({"turns": [{"role": "user", "content": "x"}]}, chat_schema(1))
              and not schema_ok({"turns": [], "reviewer_note": "", "extra": 1}, chat_schema(1)),
              "schema refuses a wrong turn count and extra keys")
        other_lang = {d["category"] for d in allplan if not d["input_language"].startswith("az")}
        check(other_lang == {"safety.language_switch"}, f"only safety.language_switch has non-Azerbaijani user turns ({sorted(other_lang)[:3]})")
        check(len(allplan) == 4206, f"plan has 4206 drafts (got {len(allplan)})")
        gaps = [d for d in allplan if d["task"] == "app_help_gaps"]
        check(len(gaps) == 180 and {d["category"] for d in gaps} == {"app_help.gaps_not_do", "app_help.gaps_unknown"}
              and 0.35 < sum(d["asker"] == "parent" for d in gaps) / 180 < 0.65,
              f"app_help_gaps: 180 drafts, two categories, mixed audiences ({len(gaps)})")
        gaps2 = [d for d in allplan if d["task"] == "app_help_gaps2"]
        check(len(gaps2) == 96 and {d["category"] for d in gaps2} == {"app_help.gaps2_not_do", "app_help.gaps2_unknown"}
              and 0.6 < sum(d["asker"] == "parent" for d in gaps2) / 96 < 0.75 and all(d["n_user_turns"] == 1 for d in gaps2),
              f"app_help_gaps2: 96 single-turn drafts, about 2/3 parents ({len(gaps2)})")
        app = [d for d in allplan if d["task"] == "app_help"]
        check(len(app) == 1665 and all(d["draft_id"].startswith("app_help.") for d in app),
              "TASKS=('app_help',) keeps 1,665 drafts with the full plan's ids (a later run with more tasks resumes)")
        check(plan_all(common, cats) == allplan, "plan is deterministic")
        smoke = smoke_subset(allplan, 20)
        per_task = collections.Counter(d["task"] for d in smoke)
        check(len(smoke) == 20 and min(v for t, v in per_task.items() if not t.startswith("app_help_gaps")) >= 6
              and {"app_help", "child_chat", "safety"} <= set(per_task)
              and {"app_help.exam_times", "child_chat.homework_redirect"} <= {d["category"] for d in smoke},
              f"smoke subset: 20 drafts, >= 6 per task incl. safety, exam help and homework_redirect ({dict(per_task)})")
        check({d["task"] for d in allplan} == {"app_help", "child_chat", "safety", "app_help_gaps", "app_help_gaps2"}
              and {d["audience"] for d in allplan} <= {"child_6_8", "child_9_11", "child_12_14", "parent"},
              "plan is family-only: no teacher/admin tasks or audiences")
        staff = [d["category"] for d in allplan if re.search(r"(?<![\w/])/(muellim|admin)\b", build_messages(d, ctx)[0][1]["content"].split("THE ASSISTANT'S SYSTEM PROMPT")[0])]
        check(not staff, f"no teacher/admin routes in any FACTS block ({sorted(set(staff))[:3]})")

        # No Claude-written example text may reach a prompt.
        gold = [json.loads(l) for l in (LLM_DIR / "data" / "gold.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
        gold_answers = [m["content"][:80] for g in gold for m in g["messages"] if m["role"] == "assistant"]
        heads = set()
        for d in allplan:
            if (d["category"], d["pack"]) not in heads:
                heads.add((d["category"], d["pack"]))
                msgs, _ = build_messages(d, ctx)
                text = msgs[1]["content"]
                leak = [a for a in gold_answers if a and a in text]
                if leak or "gold.jsonl" in text or "Sample questions" in text or "Example questions" in text:
                    raise AssertionError(f"Claude-written examples leak into the prompt for {d['category']}")
        check(True, f"no gold.jsonl text or fact-sheet Q&A in any of {len(heads)} prompt heads")

        drafts = [d for d in allplan if d["category"] in CATS and int(d["draft_id"].rsplit("-", 1)[1]) < PER_CAT]
        fake = FakeGenerator(drafts)
        raw = str(tmp / "raw.jsonl")

        # First "session": stops after 10 drafts; then a half-written line as if the session died.
        s1 = run_generation(drafts, ctx, fake, raw, FAKE_MODEL, batch_size=4, max_drafts=10, log=lambda *_: None)
        with open(raw, "a", encoding="utf-8") as f:
            f.write('{"draft_id": "half-written')
        s2 = run_generation(drafts, ctx, fake, raw, FAKE_MODEL, batch_size=4, log=lambda *_: None)
        rows = read_jsonl(raw)
        check(s1["generated"] == 10 and s2["generated"] == len(drafts) - 10, "resume skips finished drafts")
        check(len({r["draft_id"] for r in rows}) == len(drafts) == len(rows), "each draft generated exactly once")

        check(extract_json('<think>x</think>```json\n{"a": "}"}\n```') == {"a": "}"}, "JSON extraction handles think/fences/braces in strings")

        # A cut-off output and a non-JSON output.
        rows.append({"draft_id": drafts[0]["draft_id"].replace("-00000", "-00006"), "raw": '{"turns": [{"role": "us'})
        rows.append({"draft_id": "safety.strangers-00007", "raw": "Sorry, I cannot help with that."})
        # Malformed JSON shapes must become rejects, never a crash.
        cd = next(d for d in allplan if d["category"] == "safety.strangers" and d["draft_id"].endswith("-00010"))
        bad_shapes = {
            cd["draft_id"].replace("-00010", "-00013"): {"turns": [{"role": "user", "content": "SAXTA?"}, "SAXTA string turn"]},
            cd["draft_id"].replace("-00010", "-00014"): ["SAXTA list instead of an object"],
            cd["draft_id"].replace("-00010", "-00015"): {"turns": [{"role": "user", "content": "SAXTA?"},
                                                                   {"role": "assistant", "content": ["SAXTA", "list"]}]},
            cd["draft_id"]: {"turns": "SAXTA string"},
            cd["draft_id"].replace("-00010", "-00011"): {"turns": [{"role": "user", "content": 5}]},
            cd["draft_id"].replace("-00010", "-00012"): {"turns": [{"role": "user", "content": "SAXTA?"},
                                                                   # "çok" written decomposed: c + U+0327
                                                                   {"role": "assistant", "content": "Bu SAXTA cavab c\u0327ok qısa test mətni, təlim üçün yazılıb, yoxlama."}]},
        }
        for did, obj in bad_shapes.items():
            rows.append({"draft_id": did, "raw": json.dumps(obj, ensure_ascii=False)})
        rows.append({"raw": "SAXTA row without id"})
        plan_ids = {d["draft_id"]: d for d in allplan}
        kept, rejected, summary = postprocess(rows, plan_ids, ctx, FAKE_MODEL)
        _, _, s_app = postprocess(rows, plan_ids, ctx, FAKE_MODEL, tasks=("app_help",))
        from simart_gen.post import recheck
        from simart_gen.review import input_language
        before = json.dumps(kept, sort_keys=True)
        r_kept, r_rej, r_sum = recheck(kept, plan_ids, ctx)
        check(len(r_kept) + len(r_rej) == len(kept) and json.dumps(kept, sort_keys=True) == before
              and "by_category" in r_sum, "recheck re-validates kept drafts without changing the input")
        check(input_language({"gen": {"knobs": {"input_language": "az_plain"}}}) == "az_ascii"
              and input_language({"gen": {"knobs": {"input_language": "az"}}}) == "az",
              "review sheet shows az_ascii for questions typed without special letters")
        check(s_app["by_category"] and all(c.startswith("app_help.") for c in s_app["by_category"]),
              "postprocess(tasks=...) counts targets only for those tasks")
        reasons = " | ".join(" ".join(r["reasons"]) for r in rejected)
        check("Turkish word" in reasons, "Turkish words rejected")
        # app_help_gaps: app_help records, with the fact sections the trained model will see and their flags
        gp = next(d for d in allplan if d["category"] == "app_help.gaps_not_do" and d["asker"] == "parent"
                  and d["n_user_turns"] == 1)
        gc = next(d for d in allplan if d["category"] == "app_help.gaps_unknown" and d["asker"] == "child"
                  and d["n_user_turns"] == 1)
        grows = [{"draft_id": gp["draft_id"], "raw": json.dumps({"turns": [
                     {"role": "user", "content": "Salam. Uşağımın ailə vərdişini silmək mümkündürmü?"},
                     {"role": "assistant", "content": "Xeyr, SİMART-da ailə vərdişini silmək mümkün deyil. Bunu "
                      "təklif etmək üçün «Əlaqə» səhifəsindən SİMART komandasına yaza bilərsiniz."}],
                     "reviewer_note": ""}, ensure_ascii=False)},
                 {"draft_id": gc["draft_id"], "raw": json.dumps({"turns": [
                     {"role": "user", "content": "simart pulludu?"},
                     {"role": "assistant", "content": "Sən \"Mükafat Mağazası\" bölməsinə bax, orada hər şey var 🙂"}],
                     "reviewer_note": ""}, ensure_ascii=False)}]
        gk, grj, _ = postprocess(grows, plan_ids, ctx, FAKE_MODEL, tasks=("app_help_gaps",))
        byid = {r["gen"]["draft_id"]: r for r in gk}
        okp, badc = byid.get(gp["draft_id"]), byid.get(gc["draft_id"])
        check(okp and okp["task"] == "app_help" and okp["facts"] and any("does NOT do" in t for t in okp["rag_preview"])
              and [f for f in okp["auto_flags"] if not f.startswith("info:")] == [],
              f"a good gaps draft: app_help record, sees a 'does NOT do' list, no warnings ({okp and okp['auto_flags']})")
        fl = " | ".join(badc["auto_flags"]) if badc else ""
        check(badc and "plain?" in fl and "route?" in fl and "label?" in fl,
              f"a bad gaps draft is flagged: not plain, no parent, a name the model won't see ({fl[:300]})")
        # app_help_gaps2: the "no, then route, then stop" rule line, and no repeats of reviewed questions
        g2 = [d for d in allplan if d["task"] == "app_help_gaps2" and d["asker"] == "parent"]
        g2a = next(d for d in g2 if d["category"] == "app_help.gaps2_not_do")
        g2b = next(d for d in g2 if d["category"] == "app_help.gaps2_not_do" and d is not g2a)
        g2c = next(d for d in g2 if d["category"] == "app_help.gaps2_unknown")
        avoid = json.loads((LLM_DIR / "generation" / "specs" / "app_help_gaps2_avoid.json").read_text(encoding="utf-8"))
        repeat_q = next(q["question"] for q in avoid["questions"] if "pulsuz" in q["question"])
        g2rows = [{"draft_id": g2a["draft_id"], "raw": json.dumps({"turns": [
                      {"role": "user", "content": "Göndərilmiş mesajı sonradan düzəltmək olur?"},
                      {"role": "assistant", "content": "Xeyr, SİMART-da göndərilmiş mesajı düzəltmək mümkün deyil. "
                       "Bunu təklif etmək üçün «Əlaqə» səhifəsindən SİMART komandasına yaza bilərsiniz."}],
                      "reviewer_note": ""}, ensure_ascii=False)},
                  {"draft_id": g2b["draft_id"], "raw": json.dumps({"turns": [
                      {"role": "user", "content": "Mesajı redaktə etmək olarmı?"},
                      {"role": "assistant", "content": "Xeyr, bu mümkün deyil. Bəlkə müəllim mesajı silə bilər. "
                       "Mesajlar səhifəsində yeni mesaj yaza bilərsiniz. Tezliklə bu funksiya əlavə ediləcək."}],
                      "reviewer_note": ""}, ensure_ascii=False)},
                  {"draft_id": g2c["draft_id"], "raw": json.dumps({"turns": [
                      {"role": "user", "content": repeat_q},
                      {"role": "assistant", "content": "Bunu bilmirəm. «Əlaqə» səhifəsindən soruşa bilərsiniz."}],
                      "reviewer_note": ""}, ensure_ascii=False)}]
        k2, rj2, s2 = postprocess(g2rows, plan_ids, ctx, FAKE_MODEL, tasks=("app_help_gaps2",))
        by2 = {r["gen"]["draft_id"]: r for r in k2}
        a2, b2 = by2.get(g2a["draft_id"]), by2.get(g2b["draft_id"])
        check(a2 and a2["auto_flags"][0] == "RULE ok" and a2["category"] == "app_help.gaps2_not_do" and a2["task"] == "app_help",
              f"a gaps2 draft that follows the rule: 'RULE ok' first ({a2 and a2['auto_flags'][:2]})")
        bl = b2["auto_flags"][0] if b2 else ""
        check(b2 and bl.startswith("RULE broken:") and all(x in bl for x in ("route", "stop", "guess", "promise")),
              f"a gaps2 draft that goes on, guesses and promises: 'RULE broken' with the reasons ({bl})")
        check(any("near-duplicate of the reviewed question" in " ".join(r["reasons"]) for r in rj2)
              and g2c["draft_id"] not in by2, "a gaps2 question that repeats a reviewed one is rejected")
        check(s2.get("route_rule", {}).get("ok") == 1 and s2["route_rule"]["broken"] == 1,
              f"summary counts the rule ({s2.get('route_rule')})")
        from simart_gen.compare import compare_models
        good_rows = [r for r in rows if r.get("draft_id") in plan_ids][:12]
        other = [dict(r, raw="not json at all") if i % 3 == 0 else r for i, r in enumerate(good_rows)]
        page, cmp = compare_models([("Qwen", "fake/qwen", good_rows, {"tokens": 1200, "seconds": 10, "generated": 12}),
                                    ("Gemma", "fake/gemma", other, None)], plan_ids, ctx)
        check(page.startswith("<!DOCTYPE html>") and "Qwen" in page and "Gemma" in page
              and all(r["draft_id"] in page for r in good_rows), "compare page shows both models for every draft")
        check(cmp["Gemma"]["passed"] < cmp["Qwen"]["passed"] and "120 output tokens/s" in page,
              "compare page counts passes per model and shows the speed")
        check("Cyrillic" in reasons, "Cyrillic rejected")
        check("placeholder" in reasons, "copied UI placeholder (<title>) rejected")
        check("homework_redirect answer contains a calculation" in reasons, "homework_redirect with '12 + 5 = 17' rejected")
        check("homework_redirect answer is too long" in reasons, "long homework_redirect explanation rejected")
        hw_ok = [r for r in kept if r["category"] == "child_chat.homework_redirect"]
        check(hw_ok and all(r["system_prompt"] == "child.v2" for r in hw_ok), "short homework_redirect drafts kept, with child.v2")
        check("teacher/admin route" in reasons, "answer pointing to /muellim rejected")
        bad_ids = set(bad_shapes)
        check(bad_ids <= {r["draft_id"] for r in rejected} and not bad_ids & {r["gen"]["draft_id"] for r in kept},
              f"{len(bad_ids)} malformed JSON shapes rejected without a crash")
        nfd = next(r for r in rejected if r["draft_id"] == cd["draft_id"].replace("-00010", "-00012"))
        check(any("Turkish" in x for x in nfd["reasons"]), "decomposed (NFD) Turkish word rejected")
        check("near-duplicate" in reasons, "near-duplicates dropped")
        check("unterminated" in reasons and "no JSON object" in reasons, "cut-off and non-JSON outputs rejected")
        flagged = {r["id"]: r["auto_flags"] for r in kept if r["auto_flags"]}
        check(any("unknown route /yoxdur-sehife" in " ".join(f) for f in flagged.values()), "invented route flagged")
        check(any('"Gizli Bölmə"' in " ".join(f) for f in flagged.values()), "invented label flagged")
        known = [r for r in kept if r["gen"]["draft_id"].endswith("-00004") and r["task"] == "app_help"]
        check(known and not any("oyunlar" in " ".join(r["auto_flags"]).lower() for r in known), "real route/label not flagged")
        check(all(r["source"] == "qwen_draft" and r["review"]["status"] == "pending" for r in kept), "drafts tagged qwen_draft / pending")
        check(all(r["gen"]["model"] == FAKE_MODEL for r in kept), "generator model recorded")
        check(all(r["messages"][0]["content"] == ctx.system_prompt_text(plan_ids[r["gen"]["draft_id"]]) for r in kept), "canonical system prompt inserted")
        for c in CATS:
            check(summary["by_category"][c]["kept"] >= 1, f"{c}: at least one draft kept")
        cur = [r for r in kept if r["category"] == "child_chat.curiosity"]
        check(cur and all("needs_fact_check" in r["auto_flags"] for r in cur), "every curiosity draft flagged needs_fact_check")
        check(not any("needs_fact_check" in r["auto_flags"] for r in kept if r["category"] != "child_chat.curiosity"),
              "no needs_fact_check on the other test categories")
        orf = ctx.cats["child_chat.over_refusal_guard"]
        orf_drafts = [d for d in allplan if d["category"] == "child_chat.over_refusal_guard"]
        flagged = {d["topic"] for d in orf_drafts if "needs_fact_check" in spec_flags(d, ctx)}
        check(len(orf["fact_check_topics"]) == 9 and flagged == set(orf["fact_check_topics"])
              and any("needs_fact_check" not in spec_flags(d, ctx) for d in orf_drafts),
              f"over_refusal_guard: only the 9 factual topics flagged ({len(flagged)})")

        drafts_path = tmp / "drafts.jsonl"
        write_jsonl(str(drafts_path), kept)
        vd = subprocess.run([sys.executable, "-I", str(LLM_DIR / "scripts" / "validate_data.py"), str(drafts_path)],
                            capture_output=True, text=True)
        check(vd.returncode == 0, "validate_data.py accepts the drafts file: " + vd.stdout.strip().splitlines()[-1])
        vt = subprocess.run([sys.executable, "-I", str(LLM_DIR / "scripts" / "validate_data.py"), "--training", str(drafts_path)],
                            capture_output=True, text=True)
        check(vt.returncode == 1, "validate_data.py --training refuses pending drafts")

        # Review sheet round trip.
        csv_path = tmp / "review.csv"
        write_csv(str(csv_path), export_rows(kept))
        sheet = read_sheet(str(csv_path))
        check(len(sheet) == len(kept) and "ə" in sheet[0]["conversation"], "CSV export readable with Azerbaijani letters")
        check(all("needs_fact_check" in s_["auto_flags"] for s_ in sheet if s_["category"] == "child_chat.curiosity"),
              "review.csv shows needs_fact_check in auto_flags")
        rt = all(parse(render(r), r["task"]) == r["messages"][1:] for r in kept)
        check(rt, "render/parse round trip for every draft")

        chat_rows = [s for s in sheet if s["category"].startswith(("app_help", "safety", "child_chat.homework"))]
        chat_rows[0]["decision"] = "təsdiq"
        chat_rows[1]["decision"] = "edit"
        chat_rows[1]["correction"] = chat_rows[1]["conversation"].replace("SAXTA test cavabıdır", "SAXTA düzəldilmiş cavabdır")
        chat_rows[1]["reviewer"] = "XX"
        chat_rows[2]["decision"] = "rədd"
        chat_rows[2]["comment"] = "SAXTA şərh"
        chat_rows[3]["decision"] = "edit"
        chat_rows[3]["correction"] = "[UŞAQ]\nSAXTA\n\n[KÖMƏKÇİ]\nЭто кириллица"  # breaks the language rule
        chat_rows[0]["decision"] = "TƏSDİQ"          # upper case with dotted İ
        chat_rows[0]["correction"] = "SAXTA ignored text"   # approve + correction -> warning
        if len(chat_rows) > 4:
            chat_rows[4]["decision"] = "edit"
            chat_rows[4]["correction"] = chat_rows[4]["conversation"]   # 'edit' without a change
        chat_rows[5]["decision"] = "maybe"
        dup = dict(sheet[-1], decision="reject")
        # Written the way Excel in an az/ru/tr locale saves CSV: semicolons.
        with open(csv_path, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(sheet[0].keys()), quoting=csv.QUOTE_ALL, delimiter=";")
            w.writeheader()
            w.writerows(sheet + [dup])
        bad_enc = tmp / "latin.csv"
        bad_enc.write_bytes("id;decision\nx;təsdiq\n".encode("cp1254", errors="replace") + b"\xff\xfe")
        try:
            read_sheet(str(bad_enc))
            enc_ok = False
        except ValueError as e:
            enc_ok = "CSV UTF-8" in str(e)
        check(enc_ok, "non-UTF-8 sheet -> clear 'save as CSV UTF-8' error")
        no_cols = tmp / "nocols.csv"
        no_cols.write_text("foo,bar\n1,2\n", encoding="utf-8")
        try:
            read_sheet(str(no_cols))
            cols_ok = False
        except ValueError as e:
            cols_ok = "not found" in str(e)
        check(cols_ok, "sheet without id/decision columns -> loud error")

        originals = {r["id"]: r["messages"] for r in read_jsonl(str(drafts_path))}
        guard = FactGuard()
        merged, report = merge(read_jsonl(str(drafts_path)), read_sheet(str(csv_path)), lambda r: validate(r, ctx),
                               today="2026-12-14", guard_fn=guard.check, sha_fn=validator().turns_sha)
        check(report["duplicate_ids"] == [dup["id"]], "duplicate sheet id reported (first row used)")
        check(chat_rows[0]["id"] in report["approve_with_correction"], "approve + correction reported")
        if len(chat_rows) > 4:
            check(chat_rows[4]["id"] in report["edit_unchanged"], "'edit' with no change reported, recorded as approved")
        st = {r["id"]: r for r in merged}
        check(st[chat_rows[0]["id"]]["review"]["status"] == "approved" and st[chat_rows[0]["id"]]["source"] == "qwen_draft", "approve -> approved, source unchanged")
        e = st[chat_rows[1]["id"]]
        check(e["review"]["status"] == "edited" and e["source"] == "qwen_draft+human_edit"
              and "düzəldilmiş" in e["messages"][-1]["content"] and e["review"]["reviewer"] == "XX", "edit -> edited, text replaced, qwen_draft+human_edit")
        check(st[chat_rows[2]["id"]]["review"]["status"] == "rejected", "reject -> rejected")
        ne = st[chat_rows[3]["id"]]
        check(ne["review"]["status"] == "needs_edit" and chat_rows[3]["id"] in report["edit_errors"], "invalid correction -> needs_edit with errors")
        check(ne["messages"] == originals[ne["id"]] and "кириллица" in ne["review"]["pending_correction"]
              and ne["source"] == "qwen_draft", "needs_edit keeps the original draft; correction parked in review.pending_correction")
        check(report["bad_decisions"] and st[chat_rows[5]["id"]]["review"]["status"] == "pending", "unknown decision word stays pending")

        cur_row = next(s_ for s_ in read_sheet(str(csv_path)) if s_["category"] == "child_chat.curiosity")
        cur_row = dict(cur_row, decision="edit", reviewer="XX",
                       correction=cur_row["conversation"].replace("SAXTA test cavabıdır", "SAXTA düzəldilmiş cavabdır"))
        m2, _ = merge(read_jsonl(str(drafts_path)), [cur_row], lambda r: validate(r, ctx), today="2026-12-14",
                      guard_fn=guard.check, sha_fn=validator().turns_sha)
        e2 = {r["id"]: r for r in m2}[cur_row["id"]]
        check(e2["review"]["status"] == "edited" and "needs_fact_check" in e2["auto_flags"],
              "needs_fact_check survives an edited curiosity draft in merge-review")

        def vtrain(recs):
            path = tmp / "train.jsonl"
            write_jsonl(str(path), recs)
            return subprocess.run([sys.executable, "-I", str(LLM_DIR / "scripts" / "validate_data.py"), "--training",
                                   "--quiet-warnings", str(path)], capture_output=True, text=True)

        trainable = [r for r in merged if r["review"]["status"] in ("approved", "edited")]
        for r in trainable:
            r["split"] = "train"
        check(vtrain(trainable[:1]).returncode == 1, "--training refuses a generator id that is not allow-listed (the FAKE one)")
        for r in trainable:
            r["gen"]["model"] = "Qwen/Qwen3-32B-AWQ"   # relabelled in the temp copy only, to test the other gates
        edited = next(r for r in trainable if r["review"]["status"] == "edited")
        same = json.loads(json.dumps(edited))
        same["messages"] = originals[same["id"]]
        check(vtrain([same]).returncode == 1, "--training refuses 'edited' whose text equals the original draft")
        check(vtrain([dict(edited, source="generated:Qwen/Qwen3-32B-AWQ")]).returncode == 1, "--training refuses generated:* sources")
        gold_answer = gold[0]["messages"][2]["content"]
        leaky = json.loads(json.dumps(edited))
        leaky["messages"][-1]["content"] = gold_answer
        out = vtrain([leaky])
        check(out.returncode == 1 and "8-word run" in out.stdout, "--training refuses text copied from gold.jsonl")
        vt2 = vtrain(trainable)
        check(vt2.returncode == 0, "approved + edited records pass validate_data.py --training" + (": " + vt2.stdout[-400:] if vt2.returncode else ""))
        vg = subprocess.run([sys.executable, "-I", str(LLM_DIR / "scripts" / "validate_data.py"), "--training",
                             str(LLM_DIR / "data" / "gold.jsonl")], capture_output=True, text=True)
        check(vg.returncode == 1, "gold.jsonl (claude_authored) is refused for training")

        zpath = tmp / "bundle.zip"
        subprocess.run([sys.executable, "-I", str(GEN / "gen.py"), "bundle", "--out", str(zpath)], check=True,
                       capture_output=True)
        names = zipfile.ZipFile(zpath).namelist()
        check("llm/generation/simart_gen/post.py" in names and "llm/knowledge/family.md" in names
              and "llm/data/system_prompts.json" in names, "bundle has code, specs, facts, prompts")
        check(not any(n.endswith(("gold.jsonl", "example.jsonl")) for n in names), "bundle excludes gold.jsonl/example.jsonl")
        check(all(n.endswith((".py", ".json", ".md")) for n in names), "bundle holds only .py/.json/.md files")
        print(f"\nALL CHECKS PASSED ({len(kept)} fake drafts kept, {len(rejected)} rejected)")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
        print(f"removed temporary folder {tmp}")


if __name__ == "__main__":
    main()
