"""A split whose system prompts carry the retrieved app facts (app_help_v2 and later).

Built from an earlier split (same ids, same train/test membership, so results compare) by adding each
record's fact block (retrieve.facts_for: the same call the test questions and the live assistant use)
after its system prompt. Optionally:
  replace  reviewed records with ids already in the base split (e.g. corrected reference answers):
           their turns replace the base record's turns, the record stays in its train/test side;
  extra    new reviewed records (e.g. the "facts don't cover it" drafts): split with the same seed and
           rules as the base split, near-duplicates of any test record dropped from train.
Only approved/edited records are used; anything Claude-written is refused (split.trainable).

Each record gets "rag": {"sections": [...titles], "system_chars": length of the plain system prompt,
"not_do_slot": bool}, so the plain prompt can be restored exactly (strip_facts) for the no-facts control.
"""
import collections
import hashlib
import json
import pathlib

from . import retrieve
from .split import file_sha, leaks, read_jsonl, stratified_split, trainable


def render(rec, index, k=3, budget_chars=4500):
    """A copy of the record with the fact block in its system prompt and a "rag" note."""
    out = json.loads(json.dumps(rec))
    msgs = out["messages"]
    if msgs[0]["role"] != "system":
        raise ValueError(f"{rec['id']}: first message is not the system prompt")
    if retrieve.FACTS_OPEN in msgs[0]["content"]:
        raise ValueError(f"{rec['id']}: already has a fact block")
    secs, new = retrieve.facts_for(index, msgs, rec["audience"], k, budget_chars)
    out["messages"] = new
    plain_top = index.top(retrieve.query_text(msgs), k, budget_chars)
    out["rag"] = {"sections": [s.title for s in secs], "system_chars": len(msgs[0]["content"]),
                  "not_do_slot": len(secs) > len(plain_top)}
    return out


def strip_facts(messages, rag):
    """The conversation with the plain system prompt (the fact block removed)."""
    msgs = [dict(m) for m in messages]
    msgs[0]["content"] = msgs[0]["content"][: rag["system_chars"]]
    if retrieve.FACTS_OPEN in msgs[0]["content"]:
        raise ValueError("strip_facts: the fact block is still there (wrong system_chars?)")
    return msgs


def retrieval_sha():
    """Changes whenever retrieve.py or the fact sheets change (recorded in split.json)."""
    h = hashlib.sha256(open(retrieve.__file__, "rb").read())
    for name, text in sorted(retrieve.export_sheets().items()):
        h.update(name.encode())
        h.update(text.encode("utf-8"))
    return h.hexdigest()


def make_facts_split(base_dir, seed, test_frac, min_test, replace_path=None, extra_path=None, k=3,
                     budget_chars=4500):
    """-> (train, test, report)."""
    base_train = read_jsonl(base_dir / "train.jsonl")
    base_test = read_jsonl(base_dir / "test.jsonl")
    base_meta = json.loads((base_dir / "split.json").read_text(encoding="utf-8"))
    side = {r["id"]: "train" for r in base_train}
    side.update({r["id"]: "test" for r in base_test})
    rows = {r["id"]: r for r in base_train + base_test}
    report = {"base_split": base_dir.name, "base_train_sha256": base_meta.get("train_sha256"),
              "base_test_sha256": base_meta.get("test_sha256"), "source_sha256": base_meta.get("source_sha256"),
              "seed": seed, "test_fraction": test_frac,
              "min_test_per_category": min_test, "replaced": [], "extra_source": None,
              "dropped_from_train_as_near_duplicates": []}
    if replace_path:
        repl = trainable(read_jsonl(replace_path))
        report["replace_source"] = {"file": str(replace_path).rsplit("/", 1)[-1], "sha256": file_sha(replace_path)}
        for r in repl:
            if r["id"] not in rows:
                raise ValueError(f"replace: {r['id']} is not in the base split (use extra for new records)")
            new = json.loads(json.dumps(rows[r["id"]]))
            new["messages"] = [new["messages"][0]] + [m for m in r["messages"] if m["role"] != "system"]
            new["review"] = r["review"]
            new["source"] = r.get("source", new.get("source"))
            rows[r["id"]] = new
            report["replaced"].append(r["id"])
    extra_paths = [extra_path] if isinstance(extra_path, (str, pathlib.Path)) else list(extra_path or [])
    sources = []
    for path in extra_paths:
        # each file is split on its own with the same seed, so adding a later round never moves an earlier one
        extra = [r for r in trainable(read_jsonl(path)) if r["id"] not in rows]
        sources.append({"file": str(path).rsplit("/", 1)[-1], "sha256": file_sha(path), "used": len(extra)})
        if extra:
            from .split import canonical_system
            from . import PROMPTS_FILE
            cfg = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
            tr, te = stratified_split(extra, seed, test_frac, min_test)
            for split_name, part in (("train", tr), ("test", te)):
                for r in part:
                    r = json.loads(json.dumps(r))
                    r["messages"][0]["content"] = canonical_system(r, cfg)
                    rows[r["id"]] = r
                    side[r["id"]] = split_name
    if sources:
        report["extra_source"] = sources[0] if len(sources) == 1 else {
            "file": ", ".join(x["file"] for x in sources), "used": sum(x["used"] for x in sources), "files": sources}
    train = [rows[i] for i in sorted(rows) if side[i] == "train"]
    test = [rows[i] for i in sorted(rows) if side[i] == "test"]
    dropped = leaks(train, test)
    drop_ids = {a for a, _, _ in dropped}
    report["dropped_from_train_as_near_duplicates"] = [{"train": a, "test": b, "why": c} for a, b, c in dropped]
    train = [r for r in train if r["id"] not in drop_ids]
    index = retrieve.Index()
    out = {}
    for split_name, part in (("train", train), ("test", test)):
        out[split_name] = []
        for r in part:
            r = render(r, index, k, budget_chars)
            r["split"] = split_name
            out[split_name].append(r)
    allr = out["train"] + out["test"]
    blocks = [len(r["messages"][0]["content"]) - r["rag"]["system_chars"] for r in allr]
    report.update({
        "train": len(out["train"]), "test": len(out["test"]),
        "facts": {"k": k, "budget_chars": budget_chars, "retrieval_sha256": retrieval_sha(),
                  "mean_block_chars": round(sum(blocks) / max(1, len(blocks))), "max_block_chars": max(blocks),
                  "not_do_slot_used": sum(1 for r in allr if r["rag"]["not_do_slot"]),
                  "rule_child": retrieve.FACTS_RULES["child"], "rule_parent": retrieve.FACTS_RULES["parent"]},
        "by_category": {c: {"train": sum(1 for r in out["train"] if r["category"] == c),
                            "test": sum(1 for r in out["test"] if r["category"] == c)}
                        for c in sorted({r["category"] for r in allr})},
        "by_audience": {a: {"train": sum(1 for r in out["train"] if r["audience"] == a),
                            "test": sum(1 for r in out["test"] if r["audience"] == a)}
                        for a in sorted({r["audience"] for r in allr})},
    })
    report["same_ids_as_base"] = (not extra_path or not report["extra_source"]["used"]) and \
        {r["id"] for r in out["test"]} == {r["id"] for r in base_test} and \
        {r["id"] for r in out["train"]} == {r["id"] for r in base_train}
    return out["train"], out["test"], report


def readme_text(report, name):
    f = report["facts"]
    lines = [f"# Fine-tuning split `{name}` (app facts in the system prompt)", "",
             "Made by `python3 -I llm/finetune/prep.py facts-split` from the split "
             f"`{report['base_split']}`: the same records and the same train/test sides"
             + (" (plus the extra records below)" if report.get("extra_source") and report["extra_source"]["used"]
                else "") + ".",
             "Each record's system prompt is followed by the fact block that `simart_ft/retrieve.py` "
             "(`facts_for`) gives its user turns: up to "
             f"{f['k']} sections within {f['budget_chars']} characters, plus one \"What the app does NOT do\" "
             "section for a question that asks whether something exists or is possible, and one rule line "
             "(child or parent). `rag.system_chars` marks where the plain prompt ends.", "",
             f"- Train **{report['train']}**, test **{report['test']}**; same ids as `{report['base_split']}`: "
             f"{'yes' if report['same_ids_as_base'] else 'no (see below)'}",
             f"- Fact block: mean {f['mean_block_chars']} characters, max {f['max_block_chars']}; "
             f"\"does NOT do\" slot used in {f['not_do_slot_used']} records",
             f"- Retrieval sha256 (retrieve.py + fact sheets): `{f['retrieval_sha256'][:16]}…`",
             f"- Replaced records (corrected answers): {len(report['replaced'])}",
             f"- Extra records: {report['extra_source']['used'] if report.get('extra_source') else 0}",
             f"- Dropped from train as near-duplicates of test: {len(report['dropped_from_train_as_near_duplicates'])}",
             "", "Rule line, child:", "", "> " + f["rule_child"], "", "Rule line, parent:", "", "> " + f["rule_parent"],
             "", "| Category | Train | Test |", "|---|---|---|"]
    for c, v in report["by_category"].items():
        lines.append(f"| {c.split('.', 1)[-1]} | {v['train']} | {v['test']} |")
    lines += ["", "| Audience | Train | Test |", "|---|---|---|"]
    for a, v in report["by_audience"].items():
        lines.append(f"| {a} | {v['train']} | {v['test']} |")
    return "\n".join(lines) + "\n"


def check_facts_records(rows):
    """Problems with the fact blocks of a facts split (empty = fine)."""
    problems = []
    for r in rows:
        rag = r.get("rag")
        sysm = r["messages"][0]["content"]
        if not rag:
            problems.append(f"{r['id']}: no rag note")
            continue
        if sysm[rag["system_chars"]:].lstrip().split("\n", 1)[0] != retrieve.FACTS_HEADER:
            problems.append(f"{r['id']}: the fact block doesn't start at system_chars")
        if not sysm.rstrip().endswith(retrieve.rule_for(r["audience"])):
            problems.append(f"{r['id']}: the rule line doesn't match the audience {r['audience']}")
        if any(retrieve.FACTS_OPEN in m["content"] for m in r["messages"][1:]):
            problems.append(f"{r['id']}: a fact block outside the system prompt")
    return problems


def section_counts(rows):
    return collections.Counter(t for r in rows for t in r["rag"]["sections"])
