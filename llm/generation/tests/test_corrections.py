#!/usr/bin/env python3
"""Checks for apply-corrections (simart_gen/corrections.py). Stdlib only, no model.

The texts below are SAXTA (fake) fixtures for the parser, not training data.
Run: python3 -I llm/generation/tests/test_corrections.py
"""
import pathlib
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

    print()
    if FAILS:
        print(f"{len(FAILS)} CHECK(S) FAILED")
        sys.exit(1)
    print("ALL CHECKS PASSED")


if __name__ == "__main__":
    main()
