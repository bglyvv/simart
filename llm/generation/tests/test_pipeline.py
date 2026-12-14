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
from simart_gen.post import FactGuard, postprocess, validate, validator, extract_json  # noqa: E402
from simart_gen.review import export_rows, write_csv, read_sheet, merge, parse, render  # noqa: E402
from simart_gen.run import run_generation, read_jsonl, write_jsonl  # noqa: E402

FAKE_MODEL = "FAKE/test-generator"
# Filler words so fake answers differ from each other (otherwise dedup would merge them).
FILLER = ("alma armud kitab dəftər qələm masa pəncərə günəş ay ulduz dəniz çay dağ meşə quş balıq "
          "pişik it at dovşan bulud yağış qar külək səhər axşam gecə rəng mavi yaşıl qırmızı sarı").split()

CATS = ["app_help.games", "safety.strangers", "homework.math", "question_gen.single",
        "question_gen.quiz", "grade.partial", "grade.concern"]
PER_CAT = 6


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
        if mode == "unknown_route":
            answer += ' "Gizli Bölmə" düyməsini /yoxdur-sehife səhifəsində bas.'
        if mode == "known_route":
            answer += ' "Oyunlar" bölməsini /oyunlar səhifəsində aç.'
        turns.append({"role": "assistant", "content": answer})
    return {"turns": turns, "reviewer_note": "SAXTA qeyd"}


def fake_questions(d, rng, quiz):
    qs = []
    for k in range(d["question_count"]):
        q = {"type": "single", "text": f"SAXTA test sualı {k + 1}: hansı variant düzdür? {filler(rng, 4)}",
             "points": 1 if quiz else 2,
             "options": [{"text": f"Birinci SAXTA variant {k}", "isCorrect": True},
                         {"text": f"İkinci SAXTA variant {k}", "isCorrect": False}],
             "modelAnswer": ""}
        if quiz:
            q["timeLimitSeconds"] = 20
        qs.append(q)
    req = ("SAXTA viktorina sorğusu: " if quiz else "SAXTA sorğu: ") + \
        f"{d['subject']}, {d['grade']}-ci sinif, {d['question_count']} sual. Təlim üçün deyil."
    return {"request": req, "result": {"questions": qs}, "reviewer_note": ""}


def fake_grade(d, rng):
    mx = d["max_points"]
    concern = d["category"] == "grade.concern"
    sp = mx / 2 if mx >= 1 else 0.5
    sp = round(sp * 2) / 2
    if not 0 < sp < mx:
        sp = 0.5
    return {"question": f"SAXTA açıq sual: {filler(rng, 5)}?", "maxPoints": mx,
            "modelAnswer": f"SAXTA nümunə cavab: {filler(rng, 5)}.",
            "studentAnswer": f"SAXTA şagird cavabı: {filler(rng, 5)}.",
            "result": {"suggestedPoints": sp, "maxPoints": mx,
                       "feedback": "SAXTA rəy: yaxşı cəhd, təlim üçün deyil.",
                       "reasoning": "SAXTA izah: test üçün yazılıb.",
                       "confidence": "medium", "flag": "concern" if concern else None},
            "reviewer_note": ""}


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
            if d["shape"] == "chat":
                mode = {1: "turkish", 2: "cyrillic", 3: "unknown_route", 4: "known_route"}.get(idx, "ok")
                obj = fake_chat(d, rng, mode)
            elif d["shape"] == "question_gen":
                obj = fake_questions(d, rng, quiz=d["category"].endswith("quiz"))
            else:
                obj = fake_grade(d, rng)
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


def main():
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="simart_fake_"))
    try:
        common, cats = load_specs()
        ctx = PromptContext(common, cats)
        allplan = plan_all(common, cats)
        check(len(allplan) == 6090, f"plan has 6090 drafts (got {len(allplan)})")
        check(plan_all(common, cats) == allplan, "plan is deterministic")
        smoke = smoke_subset(allplan, 20)
        per_task = collections.Counter(d["task"] for d in smoke)
        check(len(smoke) == 20 and min(per_task.values()) >= 3 and len(per_task) == 6
              and "question_gen.quiz" in {d["category"] for d in smoke},
              f"smoke subset: 20 drafts, >= 3 per task incl. safety and the quiz ({dict(per_task)})")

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
        qd = next(d for d in allplan if d["category"] == "question_gen.single" and d["draft_id"].endswith("-00010"))
        gd = next(d for d in allplan if d["category"] == "grade.partial" and d["draft_id"].endswith("-00010"))
        cd = next(d for d in allplan if d["category"] == "safety.strangers" and d["draft_id"].endswith("-00010"))
        bad_shapes = {
            qd["draft_id"]: {"request": "SAXTA sorğu", "result": {"questions": ["SAXTA string question", 7]}},
            qd["draft_id"].replace("-00010", "-00011"): {"request": "SAXTA sorğu", "result": {"questions": [
                {"type": "single", "text": "SAXTA?", "points": True, "options": ["a", 3, {"text": 5, "isCorrect": "yes"}]}]}},
            qd["draft_id"].replace("-00010", "-00012"): {"request": "SAXTA sorğu", "result": "SAXTA"},
            gd["draft_id"]: {"question": "SAXTA?", "maxPoints": gd["max_points"], "modelAnswer": "x", "studentAnswer": "y",
                             "result": ["SAXTA list"]},
            gd["draft_id"].replace("-00010", "-00011"): {"question": "SAXTA?", "maxPoints": gd["max_points"], "modelAnswer": "x",
                                                         "studentAnswer": "y", "result": {"suggestedPoints": "1"}},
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
        reasons = " | ".join(" ".join(r["reasons"]) for r in rejected)
        check("Turkish word" in reasons, "Turkish words rejected")
        check("Cyrillic" in reasons, "Cyrillic rejected")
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
        rt = all(parse(render(r), r["task"]) == r["messages"][1:] for r in kept)
        check(rt, "render/parse round trip for every draft")

        chat_rows = [s for s in sheet if s["category"].startswith(("app_help", "safety", "homework"))]
        json_rows = [s for s in sheet if s["category"].startswith("grade")]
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
        json_rows[0]["decision"] = "edit"
        conv = json_rows[0]["conversation"]
        json_rows[0]["correction"] = conv.replace('"confidence": "medium"', '"confidence": "high"')
        json_rows[1]["decision"] = "edit"
        json_rows[1]["correction"] = conv.replace('"confidence": "medium"', '"confidence": ')  # broken JSON
        json_rows[2]["decision"] = "maybe"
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
        check(json.loads(st[json_rows[0]["id"]]["messages"][-1]["content"])["confidence"] == "high", "JSON-task edit applied")
        check(st[json_rows[1]["id"]]["review"]["status"] == "needs_edit", "broken JSON correction -> needs_edit")
        check(report["bad_decisions"] and st[json_rows[2]["id"]]["review"]["status"] == "pending", "unknown decision word stays pending")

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
