"""Side-by-side page for comparing two generator models on the same smoke drafts (same plan, same seeds).

Written for the native-speaker reviewer: one row per draft, each model's conversation next to the other's,
with the validator's verdict and reasons, plus pass/reject counts and speed per model at the top.
Nothing here is training data; the page only helps choose the generator.
"""
import html
import json

from .post import extract_json, postprocess


def _turns_of(raw):
    try:
        obj = extract_json(raw or "")
        turns = obj.get("turns") if isinstance(obj, dict) else None
        if isinstance(turns, list):
            return [(t.get("role", "?"), str(t.get("content", ""))) for t in turns if isinstance(t, dict)]
    except Exception:   # noqa: BLE001  a broken output is shown as raw text
        pass
    return None


def _cell(row, verdict):
    if row is None:
        return '<td class="none">(no output)</td>'
    ok, reasons = verdict
    head = ('<div class="ok">passed</div>' if ok else
            '<div class="bad">rejected: ' + html.escape("; ".join(reasons)[:400]) + "</div>")
    turns = _turns_of(row.get("raw"))
    if turns is None:
        body = "<pre>" + html.escape(str(row.get("raw", ""))[:3000]) + "</pre>"
    else:
        body = "".join(f'<p class="{html.escape(r)}"><b>{"İstifadəçi" if r == "user" else "Köməkçi"}:</b> '
                       f"{html.escape(c)}</p>" for r, c in turns)
    return f"<td>{head}{body}<div class=\"tok\">{row.get('n_tokens', '?')} tokens</div></td>"


def compare_models(runs, plan_by_id, ctx):
    """runs: [(label, model_id, raw_rows, speed_dict_or_None)]. Returns (html_text, summary_dict)."""
    verdicts, by_id, summary = {}, {}, {}
    for label, model_id, rows, speed in runs:
        kept, rejected, s = postprocess(rows, plan_by_id, ctx, model_id)
        v = {r["draft_id"]: (False, r["reasons"]) for r in rejected if r.get("draft_id")}
        for rec in kept:
            v[rec["gen"]["draft_id"]] = (True, rec.get("auto_flags") or [])
        # postprocess dedups: a row with no verdict was a duplicate of another output
        for row in rows:
            v.setdefault(row.get("draft_id"), (False, ["duplicate of another output"]))
        verdicts[label] = v
        by_id[label] = {r.get("draft_id"): r for r in rows}
        summary[label] = {"model": model_id, "outputs": len(rows), "passed": len(kept), "rejected": len(rejected),
                          "reject_reasons": s.get("reject_reasons", {}), "hit_token_limit": s.get("hit_token_limit", 0),
                          "speed": speed}
    ids = sorted({i for lab in by_id for i in by_id[lab] if i}, key=lambda i: (plan_by_id.get(i, {}).get("category", ""), i))
    labels = [r[0] for r in runs]
    head = "".join(f"<th>{html.escape(lab)}<br><small>{html.escape(summary[lab]['model'])}</small></th>" for lab in labels)
    rows_html = []
    for i in ids:
        d = plan_by_id.get(i, {})
        meta = (f"<b>{html.escape(i)}</b><br>{html.escape(d.get('category', ''))}<br>"
                f"asker: {html.escape(str(d.get('audience', '')))}<br>style: {html.escape(str(d.get('style', '')))[:80]}")
        cells = "".join(_cell(by_id[lab].get(i), verdicts[lab].get(i, (False, ["no output"]))) for lab in labels)
        rows_html.append(f"<tr><td class=\"meta\">{meta}</td>{cells}</tr>")
    stats = []
    for lab in labels:
        s = summary[lab]
        sp = s["speed"] or {}
        rate = (f"{sp['tokens'] / sp['seconds']:.0f} output tokens/s, {sp['tokens'] / max(1, sp['generated']):.0f} per draft"
                if sp.get("tokens") and sp.get("seconds") else "speed unknown")
        stats.append(f"<li><b>{html.escape(lab)}</b> ({html.escape(s['model'])}): {s['passed']} of {s['outputs']} passed, "
                     f"{s['hit_token_limit']} hit the token limit; {rate}. Reasons: "
                     f"{html.escape(json.dumps(s['reject_reasons'], ensure_ascii=False))}</li>")
    page = f"""<!DOCTYPE html><html lang="az"><head><meta charset="utf-8"><title>Generator comparison</title>
<style>body{{font:14px/1.45 system-ui,sans-serif;margin:16px}}table{{border-collapse:collapse;width:100%}}
td,th{{border:1px solid #ccc;padding:8px;vertical-align:top}}td.meta{{width:14%;font-size:12px;color:#444}}
.ok{{color:#176c2e;font-weight:600}}.bad{{color:#a3161b;font-weight:600}}p.user{{background:#f2f4f7;padding:4px 6px}}
p.assistant{{padding:4px 6px}}.tok{{color:#888;font-size:11px}}pre{{white-space:pre-wrap}}</style></head><body>
<h1>Generator comparison: the same smoke drafts, same seeds</h1>
<p>Drafts only, not training data. Judge the Azerbaijani: correct, natural, right register, right facts.</p>
<ul>{''.join(stats)}</ul>
<table><tr><th>draft</th>{head}</tr>{''.join(rows_html)}</table></body></html>"""
    return page, summary
