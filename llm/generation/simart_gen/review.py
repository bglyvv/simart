"""Native-speaker review: drafts.jsonl -> review sheet -> reviewed.jsonl.

The sheet has one row per draft. The reviewer fills "decision"
(approve / edit / reject; Azerbaijani words are accepted too), and for
"edit" pastes the corrected conversation into "correction", keeping the
[UŞAQ] / [VALİDEYN] / [MÜƏLLİM] / [ADMİN] / [KÖMƏKÇİ] markers on their own
lines. See REVIEW_GUIDE.az.md.

Merging back:
  approve -> review.status "approved" (source stays "qwen_draft")
  edit    -> the correction replaces the turns; review.status "edited",
             source "qwen_draft+human_edit"; re-validated, and if the
             correction breaks a rule the record becomes "needs_edit"
  reject  -> review.status "rejected" (kept for statistics, never trained on)
  empty   -> stays "pending"
"""
import copy
import csv
import datetime
import io
import json
import re
import unicodedata

from . import SOURCE_EDITED

COLUMNS = ["id", "category", "audience", "input_language", "auto_flags", "generator_note",
           "conversation", "decision", "correction", "comment", "reviewer"]
USER_MARK = {"child_6_8": "UŞAQ", "child_9_11": "UŞAQ", "child_12_14": "UŞAQ",
             "parent": "VALİDEYN", "teacher": "MÜƏLLİM", "admin": "ADMİN"}
ASSISTANT_MARK = "KÖMƏKÇİ"
# Upper-cased forms; Python upper-cases a typed "i" to "I" (not "İ"), so both spellings are listed.
USER_MARKS = {"UŞAQ", "VALİDEYN", "VALIDEYN", "MÜƏLLİM", "MÜƏLLIM", "ADMİN", "ADMIN", "İSTİFADƏÇİ",
              "ISTIFADƏÇI", "USER", "USAQ", "MUELLIM"}
ASSISTANT_MARKS = {"KÖMƏKÇİ", "KÖMƏKÇI", "KOMEKCI", "ASSISTANT"}
MARK_RE = re.compile(r"^\s*\[([^\]\n]{2,20})\]\s*$")
DECISIONS = {
    "approve": "approved", "approved": "approved", "təsdiq": "approved", "tesdiq": "approved", "ok": "approved",
    "edit": "edited", "edited": "edited", "düzəliş": "edited", "duzelis": "edited",
    "reject": "rejected", "rejected": "rejected", "rədd": "rejected", "redd": "rejected",
}
JSON_TASKS = {"question_gen", "grade_suggest"}   # retired tasks; only old style_ref records still have them


def _pretty(content, task):
    if task in JSON_TASKS:
        try:
            return json.dumps(json.loads(content), ensure_ascii=False, indent=2)
        except json.JSONDecodeError:
            return content
    return content


def render(rec):
    """The conversation as editable text (system prompt left out: it never changes)."""
    blocks = []
    for m in rec["messages"][1:]:
        mark = USER_MARK[rec["audience"]] if m["role"] == "user" else ASSISTANT_MARK
        body = m["content"] if m["role"] == "user" else _pretty(m["content"], rec["task"])
        blocks.append(f"[{mark}]\n{body}")
    return "\n\n".join(blocks)


def parse(text, task):
    """Inverse of render(). Returns a list of {role, content}."""
    turns, role, buf = [], None, []
    text = unicodedata.normalize("NFC", text or "")

    def flush():
        if role is not None:
            turns.append({"role": role, "content": "\n".join(buf).strip()})

    for line in text.replace("\r\n", "\n").split("\n"):
        m = MARK_RE.match(line)
        tag = m.group(1).strip().upper() if m else None
        if tag in USER_MARKS or tag in ASSISTANT_MARKS:
            flush()
            role, buf = ("user" if tag in USER_MARKS else "assistant"), []
        else:
            if role is None and line.strip():
                raise ValueError("text before the first [marker] line")
            buf.append(line)
    flush()
    if not turns:
        raise ValueError("no [marker] lines found")
    for t in turns:
        if t["role"] == "assistant" and task in JSON_TASKS:
            try:
                t["content"] = json.dumps(json.loads(t["content"]), ensure_ascii=False)
            except json.JSONDecodeError as e:
                raise ValueError(f"the [KÖMƏKÇİ] part must be valid JSON for this task: {e}")
    return turns


def has_markers(text):
    return any(MARK_RE.match(l) for l in (text or "").splitlines())


def bare_to_marked(rec, text, first_exchange=False):
    """A correction written without [..] marker lines is taken as the whole answer.
    One assistant turn: it replaces that turn. Several: only with first_exchange (a per-row decision by the
    operator that the text answers the first user turn), and then the conversation keeps just the first user
    turn, verbatim, and this answer. Otherwise ValueError. Returns (marked text, truncated?)."""
    turns = rec["messages"][1:]
    mark = USER_MARK[rec["audience"]]
    n_answers = sum(t["role"] == "assistant" for t in turns)
    if n_answers == 1:
        keep, truncated = turns, False
    elif first_exchange:
        keep, truncated = turns[:2], True
    else:
        raise ValueError(f"correction without [..] marker lines, but the conversation has {n_answers} answers: "
                         "write it whole with the marker lines, or decide that it answers the first question only")
    return "\n\n".join(f"[{mark if t['role'] == 'user' else ASSISTANT_MARK}]\n"
                        f"{text.strip() if t['role'] == 'assistant' else t['content']}" for t in keep), truncated


INPUT_LANGUAGE_NAMES = {"az_plain": "az_ascii"}   # the user typed Azerbaijani without ə, ş, ğ ...


def input_language(rec):
    """How the user's message was written: from the draft's plan knobs ("az", "az_ascii", "ru", ...)."""
    lang = ((rec.get("gen") or {}).get("knobs") or {}).get("input_language") or rec.get("input_language") or "az"
    return INPUT_LANGUAGE_NAMES.get(lang, lang)


def export_rows(records):
    rows = []
    for rec in sorted(records, key=lambda r: (r["category"], r["id"])):
        rows.append({
            "id": rec["id"], "category": rec["category"], "audience": rec["audience"],
            "input_language": input_language(rec),
            "auto_flags": "; ".join(rec.get("auto_flags") or []),
            "generator_note": rec.get("notes") or "",
            "conversation": render(rec),
            "decision": "", "correction": "", "comment": "", "reviewer": "",
        })
    return rows


def write_csv(path, rows):
    # utf-8-sig so Excel shows ə, ğ, ş correctly; Google Sheets reads it too.
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLUMNS, quoting=csv.QUOTE_ALL)
        w.writeheader()
        w.writerows(rows)


def write_xlsx(path, rows, columns=None, widths=None):
    """With openpyxl (present on Kaggle) the full sheet; without it (the Mac's system Python) a plain one from
    xlsx_lite (no decision drop-down, no flag colour). columns/widths default to the review sheet's; a "decision"
    column gets the approve/edit/reject list. Returns True."""
    columns = columns or COLUMNS
    widths = widths or {"id": 30, "category": 26, "audience": 12, "input_language": 10, "auto_flags": 45,
                        "generator_note": 30, "conversation": 90, "decision": 12, "correction": 90,
                        "comment": 30, "reviewer": 9}
    try:
        from openpyxl import Workbook
        from openpyxl.styles import Alignment, Font, PatternFill
        from openpyxl.worksheet.datavalidation import DataValidation
    except ImportError:
        from . import xlsx_lite
        xlsx_lite.write(path, rows, columns, widths)
        return True
    wb = Workbook()
    ws = wb.active
    ws.title = "review"
    ws.append(columns)
    for c in ws[1]:
        c.font = Font(bold=True)
    for r in rows:
        ws.append([r.get(k, "") for k in columns])
    from openpyxl.utils import get_column_letter
    for n, name in enumerate(columns, 1):
        ws.column_dimensions[get_column_letter(n)].width = widths.get(name, 14)
    flagged = PatternFill("solid", start_color="FFF2CC", end_color="FFF2CC")   # light yellow: read the flags first
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment = Alignment(wrap_text=True, vertical="top")
        if "auto_flags" in columns and row[columns.index("auto_flags")].value:
            row[columns.index("auto_flags")].fill = flagged
    ws.auto_filter.ref = ws.dimensions
    if "decision" in columns:
        dv = DataValidation(type="list", formula1='"approve,edit,reject"', allow_blank=True)
        ws.add_data_validation(dv)
        col = get_column_letter(columns.index("decision") + 1)
        dv.add(f"{col}2:{col}{len(rows) + 1}")
    ws.freeze_panes = "A2"
    wb.save(path)
    return True


REQUIRED_COLUMNS = ("id", "decision", "correction")


def _check_columns(header, path, required=REQUIRED_COLUMNS):
    missing = [c for c in required if c not in header]
    if missing:
        raise ValueError(f"{path}: columns {missing} not found (got {header}). The sheet must keep the "
                         "header row as exported; if it came from Excel, save it as 'CSV UTF-8'.")


def read_sheet(path, required=REQUIRED_COLUMNS):
    """Reads the reviewed sheet (.xlsx, or CSV with comma, semicolon or tab separators)."""
    if str(path).lower().endswith(".xlsx"):
        try:
            from openpyxl import load_workbook
            it = load_workbook(path, read_only=True).active.iter_rows(values_only=True)
        except ImportError:
            from . import xlsx_lite
            it = iter(xlsx_lite.read(path))
        header = [str(h or "").strip() for h in next(it)]
        _check_columns(header, path, required)
        return [{h: ("" if v is None else str(v)) for h, v in zip(header, row)} for row in it]
    try:
        with open(path, encoding="utf-8-sig", newline="") as f:
            data = f.read()
    except UnicodeDecodeError:
        raise ValueError(f"{path} is not UTF-8 text. In Excel use File → Save As → 'CSV UTF-8 (Comma delimited)'; "
                         "in Google Sheets use File → Download → CSV.")
    first = data.split("\n", 1)[0]
    # Excel in az/ru/tr locales writes ';' between columns.
    delim = max((",", ";", "\t"), key=first.count)
    rows = list(csv.DictReader(io.StringIO(data), delimiter=delim))
    header = [h.strip() for h in (rows[0].keys() if rows else next(csv.reader(io.StringIO(first), delimiter=delim)))]
    _check_columns(header, path, required)
    return [{(k or "").strip(): (v or "") for k, v in r.items()} for r in rows]


def norm_decision(value):
    """'TƏSDİQ', 'Təsdiq', ' approve ' -> a key of DECISIONS. Python lower-cases 'İ' to
    'i' + U+0307, so that dot is removed."""
    v = unicodedata.normalize("NFC", value or "").strip().replace("İ", "i").lower().replace("\u0307", "")
    return v.replace("ı", "i") if v.replace("ı", "i") in DECISIONS else v


def merge(records, sheet_rows, validate_fn, today=None, guard_fn=None, sha_fn=None, first_exchange_ids=(),
          provenance=None):
    """Applies the reviewer's decisions. validate_fn(rec) -> (errors, warnings);
    guard_fn(rec) -> app-help flags (optional); sha_fn(messages) -> hash of the turns
    (optional; recorded as gen.original_sha so an 'edited' record can be told from the draft).
    A correction that breaks a rule never replaces the draft: it is kept in
    review.pending_correction and the record becomes needs_edit. A correction without marker lines is the
    whole answer (bare_to_marked; first_exchange_ids: rows the operator decided answer the first question only).
    provenance: extra fields for every decided record's review (e.g. who wrote the corrections). Returns (records, report)."""
    today = today or datetime.date.today().isoformat()
    by_id = {r["id"]: r for r in records}
    report = {"approved": 0, "edited": 0, "rejected": 0, "pending": 0, "needs_edit": 0,
              "unknown_ids": [], "duplicate_ids": [], "bad_decisions": [], "approve_with_correction": [],
              "edit_unchanged": [], "edit_errors": {}, "first_exchange_only": []}
    seen = set()
    for row in sheet_rows:
        rid = (row.get("id") or "").strip()
        if not rid:
            continue
        rec = by_id.get(rid)
        if rec is None:
            report["unknown_ids"].append(rid)
            continue
        if rid in seen:
            report["duplicate_ids"].append(rid)
            continue
        seen.add(rid)
        raw_dec = norm_decision(row.get("decision"))
        correction = unicodedata.normalize("NFC", row.get("correction") or "")
        if not raw_dec:
            report["pending"] += 1
            continue
        status = DECISIONS.get(raw_dec)
        if status is None:
            report["bad_decisions"].append(f"{rid}: {raw_dec!r}")
            report["pending"] += 1
            continue
        if status == "approved" and correction.strip():
            report["approve_with_correction"].append(rid)
        review = {"status": status, "reviewer": (row.get("reviewer") or "").strip() or None, "date": today}
        if provenance:
            review.update(provenance)
        comment = (row.get("comment") or "").strip()
        if comment:
            review["comment"] = comment
        if status == "edited":
            cand = copy.deepcopy(rec)
            try:
                if correction.strip() and not has_markers(correction):
                    correction, truncated = bare_to_marked(rec, correction, rid in first_exchange_ids)
                    if truncated:
                        review["first_exchange_only"] = True
                        report["first_exchange_only"].append(rid)
                turns = parse(correction, rec["task"])
                original = [{"role": m["role"], "content": unicodedata.normalize("NFC", m["content"])}
                            for m in rec["messages"][1:]]
                if turns == original:
                    report["edit_unchanged"].append(rid)
                    review["status"] = status = "approved"
                else:
                    gen = cand.setdefault("gen", {})
                    if sha_fn and "original_sha" not in gen:
                        gen["original_sha"] = sha_fn(rec["messages"])
                    cand["messages"] = rec["messages"][:1] + turns
                    cand["source"] = SOURCE_EDITED
                    cand["review"] = review
                    errs, _ = validate_fn(cand)
            except Exception as e:  # a bad correction must never stop the merge
                errs = [f"{type(e).__name__}: {e}" if not isinstance(e, ValueError) else str(e)]
            if status == "edited":
                if errs:
                    review = dict(review, status="needs_edit", pending_correction=correction, errors=errs)
                    rec["review"] = review
                    report["edit_errors"][rid] = errs
                    report["needs_edit"] += 1
                    continue
                if guard_fn:
                    # the route/label guard runs again on the edit; spec flags such as needs_fact_check stay
                    keep = [f for f in (rec.get("auto_flags") or []) if f == "needs_fact_check"]
                    cand["auto_flags"] = guard_fn(cand) + keep
                by_id[rid] = rec = cand
        rec["review"] = review
        report[status] += 1
    report["pending"] += sum(1 for rid in by_id if rid not in seen)
    return list(by_id.values()), report
