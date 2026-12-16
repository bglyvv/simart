#!/usr/bin/env python3
"""Checks for apply-corrections (simart_gen/corrections.py). Stdlib only, no model.

The texts below are SAXTA (fake) fixtures for the parser, not training data.
Run: python3 -I llm/generation/tests/test_corrections.py
"""
import pathlib
import json
import sys

GEN = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(GEN))

from simart_gen.corrections import NotApplied, apply_instruction  # noqa: E402
from simart_gen.review import parse  # noqa: E402

FAILS = []


def check(cond, label):
    print(("ok   " if cond else "FAIL ") + label)
    if not cond:
        FAILS.append(label)


def conv(*texts):
    return [{"role": "user" if i % 2 == 0 else "assistant", "content": t} for i, t in enumerate(texts)]


def applied(turns, instr):
    try:
        return apply_instruction(turns, instr), None
    except NotApplied as e:
        return None, str(e)


ONE = conv("SAXTA sual?", "SAXTA cavab bir. Birinci cümlə. Sonuncu cümlə.")
TWO = conv("SAXTA sual bir?", "Cavab alfa və beta.", "SAXTA sual iki?", "Cavab qamma və beta.")


def main():
    out, err = applied(ONE, '"cavab bir" → "cavab iki"')
    check(out and out[1]["content"] == "SAXTA cavab iki. Birinci cümlə. Sonuncu cümlə." and out[0] == ONE[0],
          "unique match is replaced, user turn untouched")

    out, err = applied(ONE, '"yoxdur" → "var"')
    check(out is None and "not found" in err, "missing match: row not applied")

    out, err = applied(conv("SAXTA?", "beta beta"), '"beta" → "qamma"')
    check(out is None and "ambiguous: 2 matches" in err, "double match: ambiguous, not applied")

    out, err = applied(conv("SAXTA?", "beta beta"), '"beta" → "qamma" (hər yerdə)')
    check(out and out[1]["content"] == "qamma qamma", "(hər yerdə) replaces every match")

    out, err = applied(ONE, '"Birinci cümlə." sil')
    check(out and out[1]["content"] == "SAXTA cavab bir. Sonuncu cümlə.", "sil deletes, no double space left")

    out, err = applied(TWO, 'T2: "beta" → "delta"')
    check(out and out[1]["content"] == "Cavab alfa və beta." and out[3]["content"] == "Cavab qamma və delta.",
          "T2 scope: only the second exchange is changed")
    out, err = applied(TWO, '"beta" → "delta"')
    check(out is None and "ambiguous" in err, "without a T scope the same text is ambiguous across turns")
    out, err = applied(TWO, 'T3: "beta" → "delta"')
    check(out is None and "exchange" in err, "T beyond the conversation: not applied")

    out, err = applied(ONE, '"Yeni SAXTA cavab, tam mətn."')
    check(out and out[1]["content"] == "Yeni SAXTA cavab, tam mətn.", "bare full answer replaces the only assistant turn")
    out, err = applied(TWO, '"Yeni SAXTA cavab."')
    check(out is None and "2 assistant turns" in err, "bare full answer with 2 assistant turns: not applied")
    out, err = applied(TWO, 'T1: "alfa" → "omeqa". T2: "Yeni SAXTA cavab."')
    check(out and out[1]["content"] == "Cavab omeqa və beta." and out[3]["content"] == "Yeni SAXTA cavab.",
          "T-scoped full answer plus an edit in another turn")

    out, err = applied(ONE, '"cavab bir" → "cavab iki"; son cümləni sil')
    check(out is None and err.startswith("free-text instruction"), "mixed row (quote edit + free text) left unapplied")
    out, err = applied(ONE, '"cavab bir" → "cavab iki"; "yoxdur" sil')
    check(out is None and "not found" in err, "one failing piece leaves the whole row unapplied")

    out, err = applied(conv("SAXTA?", "Bas “Başla”  düyməsinə."), '"\'Başla\' düyməsinə" → "\'Başla\' düyməsini bas"')
    check(out and "düyməsini bas" in out[1]["content"], "quote style and whitespace are normalised when matching")

    out, err = applied(conv("SAXTA?", "SAXTA cavab dedi və bitdi."), '"cavab dedi ... bitdi" → "cavab bitdi"')
    check(out and out[1]["content"] == "SAXTA cavab bitdi.", "a span shortened with ... is matched from start to end")

    out, err = applied(conv("SAXTA?", "ama amaç ama"), '"ama" → "amma"')
    check(out is None and "ambiguous" in err, "whole-word matching first (2 words, not 3 substrings)")
    out, err = applied(conv("SAXTA?", "bir ama və amaç"), '"ama" → "amma"')
    check(out and out[1]["content"] == "bir amma və amaç", "a whole word is preferred over a substring")

    out, err = applied(conv("SAXTA?", "a lentedə b"), '"lentedə"/"ləntada" → "lentdə" (hər yerdə)')
    check(out and out[1]["content"] == "a lentdə b", "alternatives: one of them found is enough")

    out, err = applied(conv("SAXTA?", "Bas „Yadda saxla“ və „Geri“."), "„…“ dırnaqları → '…'")
    check(out and out[1]["content"] == "Bas 'Yadda saxla' və 'Geri'.", "quote-mark change keeps the words")

    out, err = applied(conv("SAXTA?", "saət 24 saət qalıbsa"), '"24 saət qalıbsa" → "24 saatdan az qalıbsa"; "saət" → "saat"')
    check(out and out[1]["content"] == "saat 24 saatdan az qalıbsa",
          "olds are looked up in the original text; an edit inside a longer one is covered by it")

    out, _ = applied(TWO, 'T1: "alfa" → "omeqa"')
    from simart_gen.review import render
    rec = {"audience": "child_9_11", "task": "app_help", "messages": [{"role": "system", "content": "x"}] + out}
    check(parse(render(rec), "app_help") == out, "applied turns survive the [UŞAQ]/[KÖMƏKÇİ] round trip")
    ref_fixes()
    bare_answers()

    print()
    if FAILS:
        print(f"{len(FAILS)} CHECK(S) FAILED")
        sys.exit(1)
    print("ALL CHECKS PASSED")


def bare_answers():
    """merge(): a correction without marker lines is the whole answer; multi-turn only with first_exchange_ids."""
    from simart_gen.review import merge
    sysm = {"role": "system", "content": "x"}
    one = {"id": "a", "task": "app_help", "audience": "parent", "messages": [sysm,
           {"role": "user", "content": "Sual?"}, {"role": "assistant", "content": "Köhnə cavab."}]}
    two = {"id": "b", "task": "app_help", "audience": "child_9_11", "messages": [sysm,
           {"role": "user", "content": "Birinci sual?"}, {"role": "assistant", "content": "Köhnə 1."},
           {"role": "user", "content": "İkinci sual?"}, {"role": "assistant", "content": "Köhnə 2."}]}
    three = json.loads(json.dumps(two)); three["id"] = "c"
    rows = [{"id": i, "decision": "edit", "correction": "SAXTA yeni cavab."} for i in ("a", "b", "c")]
    recs, rep = merge([one, two, three], rows, lambda r: ([], []), first_exchange_ids={"c"},
                      provenance={"provenance": "hand-written"})
    by = {r["id"]: r for r in recs}
    check(by["a"]["messages"][1:] == [{"role": "user", "content": "Sual?"}, {"role": "assistant", "content": "SAXTA yeni cavab."}]
          and by["a"]["review"]["provenance"] == "hand-written", "a bare answer replaces a single answer; provenance stored")
    check(by["b"]["review"]["status"] == "needs_edit" and "b" in rep["edit_errors"], "multi-turn bare answer refused by default")
    check(by["c"]["review"]["status"] == "edited" and by["c"]["review"].get("first_exchange_only")
          and [m["content"] for m in by["c"]["messages"][1:]] == ["Birinci sual?", "SAXTA yeni cavab."]
          and rep["first_exchange_only"] == ["c"], "with first_exchange_ids: the first question (verbatim) + the answer")


def ref_fixes():
    """export-ref-fixes -> a filled sheet -> apply-ref-fixes, on temp copies (the real sheet is never touched)."""
    import json, subprocess, tempfile
    from simart_gen import xlsx_lite
    from simart_gen.review import read_sheet
    llm = GEN.parent
    audit, reviewed = llm / "finetune" / "rag_eval" / "fact_audit.jsonl", llm / "data" / "drafts" / "full_v2" / "reviewed.jsonl"
    if not audit.exists() or not reviewed.exists():
        print("skip ref_fixes: no fact audit / reviewed records here")
        return
    tmp = pathlib.Path(tempfile.mkdtemp())
    run = lambda *a: subprocess.run([sys.executable, "-I", str(GEN / "gen.py"), *a], capture_output=True, text=True)
    r = run("export-ref-fixes", str(audit), str(reviewed), "--out", str(tmp / "fixes.xlsx"))
    rows = read_sheet(tmp / "fixes.xlsx", required=("id", "correction"))
    want = {json.loads(l)["id"] for l in audit.read_text(encoding="utf-8").splitlines() if json.loads(l).get("ref_issue")}
    check(r.returncode == 0 and {x["id"] for x in rows} == want and all(x["flagged"] and x["current_answer"] for x in rows),
          f"export-ref-fixes: one row per flagged reference ({len(rows)}/{len(want)}) {r.stderr[-300:]}")
    recs = {json.loads(l)["id"]: json.loads(l) for l in reviewed.read_text(encoding="utf-8").splitlines() if l.strip()}
    single = [x for x in rows if sum(m["role"] == "assistant" for m in recs[x["id"]]["messages"]) == 1]
    a, b = single[0], single[1]
    a["correction"] = "SAXTA düzəldilmiş cavab: nəticələri imtahanın müəllifi elan edir, sonra bal görünür."
    b["correction"] = b["conversation"].replace(b["current_answer"].split("\n\n")[0], "SAXTA ikinci cavab mətni.", 1)
    cols = list(rows[0].keys())
    xlsx_lite.write(tmp / "filled.xlsx", rows, cols)
    r = run("apply-ref-fixes", str(tmp / "filled.xlsx"), str(reviewed), "--out", str(tmp / "fixed.jsonl"))
    fixed = {json.loads(l)["id"]: json.loads(l) for l in (tmp / "fixed.jsonl").read_text(encoding="utf-8").splitlines()} \
        if (tmp / "fixed.jsonl").exists() else {}
    check(r.returncode == 0 and set(fixed) == {a["id"], b["id"]}, f"apply-ref-fixes: only the filled rows ({r.stdout[-400:]})")
    fa = fixed.get(a["id"], {"messages": [{}], "review": {}})
    check(fa["messages"][-1].get("content") == a["correction"] and fa["messages"][:-1] == recs[a["id"]]["messages"][:-1]
          and fa["review"].get("status") == "edited" and fa["review"].get("reference_fix"),
          "a bare answer replaces the only answer; the question and system prompt stay")
    check("SAXTA ikinci cavab mətni." in fixed.get(b["id"], {"messages": [{"content": ""}]})["messages"][-1]["content"],
          "a whole conversation with markers is accepted")
    a["correction"] = "short"
    b["correction"] = ""
    xlsx_lite.write(tmp / "bad.xlsx", rows, cols)
    r = run("apply-ref-fixes", str(tmp / "bad.xlsx"), str(reviewed), "--out", str(tmp / "bad.jsonl"))
    check(r.returncode == 1 and a["id"] in r.stdout, f"a correction that breaks a rule is reported, not merged ({r.stdout[-300:]})")
    r = run("apply-ref-fixes", str(tmp / "bad.xlsx"), str(reviewed), "--out", str(reviewed))
    check(r.returncode != 0 and "--out must be a new file" in (r.stderr + r.stdout), "never overwrites reviewed.jsonl")
    import shutil
    shutil.rmtree(tmp)


if __name__ == "__main__":
    main()
