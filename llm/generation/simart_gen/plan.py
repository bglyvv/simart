"""Turns the specs into a deterministic list of drafts to generate.

Each draft gets its own knobs (audience, input language, writing style,
topic, number of turns, ...) from a random generator seeded with
"<global seed>|<category>|<index>". The same specs and seed always give the
same plan, so a run that stops can resume by skipping the draft ids it has
already written.
"""
import json
import math
import random

from . import SPECS_DIR

GLOBAL_SEED = 20261214
SPEC_FILES = ("app_help", "homework", "child_chat", "safety", "question_gen", "grade")
CHILD_BANDS = ("child_6_8", "child_9_11", "child_12_14")
ASKER_PROMPT = {"child": "child.v1", "parent": "parent_help.v1", "teacher": "teacher_help.v1", "admin": "teacher_help.v1"}
MAX_NEW_TOKENS = {"chat": 1000, "question_gen": 1600, "grade": 700}


def load_specs(specs_dir=SPECS_DIR):
    common = json.loads((specs_dir / "common.json").read_text(encoding="utf-8"))
    cats = []
    for name in SPEC_FILES:
        spec = json.loads((specs_dir / f"{name}.json").read_text(encoding="utf-8"))
        for c in spec["categories"]:
            merged = dict(spec["defaults"])
            merged.update(c)
            merged["task_instructions"] = spec["instructions"]
            merged["spec_file"] = name
            cats.append(merged)
    ids = [c["id"] for c in cats]
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate category ids in specs")
    return common, cats


def _weighted(rng, weights):
    items = [(k, w) for k, w in weights.items() if w > 0]
    total = sum(w for _, w in items)
    x = rng.random() * total
    for k, w in items:
        x -= w
        if x <= 0:
            return k
    return items[-1][0]


def packs_of(cat):
    """Pack 0 is the category's own facts/topics; extra packs come from 'packs'."""
    return [{"facts": cat.get("facts", []), "topics": cat.get("topics", [])}] + list(cat.get("packs", []))


def plan_category(cat, common, seed=GLOBAL_SEED, overgenerate=None):
    over = overgenerate if overgenerate is not None else common["overgenerate"]
    n = math.ceil(cat["target"] * over)
    packs = packs_of(cat)
    drafts = []
    for i in range(n):
        rng = random.Random(f"{seed}|{cat['id']}|{i}")
        pack = i % len(packs)
        asker = _weighted(rng, cat["askers"])
        audience = rng.choice(CHILD_BANDS) if asker == "child" else asker
        d = {
            "draft_id": f"{cat['id']}-{i:05d}",
            "category": cat["id"],
            "task": cat["task"],
            "shape": cat["shape"],
            "pack": pack,
            "asker": asker,
            "audience": audience,
            "system_prompt": cat.get("system_prompt") or ASKER_PROMPT[asker],
            "input_language": _weighted(rng, cat["input_languages"]),
            "style": rng.choice(common["styles"][asker]),
            "n_user_turns": 1,
            "seed": rng.randrange(2 ** 31),
            "max_new_tokens": MAX_NEW_TOKENS[cat["shape"]],
        }
        topics = packs[pack]["topics"]
        if topics:
            d["topic"] = rng.choice(topics)
        if rng.random() < cat.get("multi_turn_share", 0):
            d["n_user_turns"] = rng.choice((2, 2, 3))
        if cat.get("directness"):
            d["directness"] = rng.choice(cat["directness"])
            if "first question" in d["directness"] and d["n_user_turns"] == 1:
                d["n_user_turns"] = 2
        if cat["shape"] in ("question_gen", "grade"):
            subjects = cat.get("subjects_override") or cat["subjects"]
            d["subject"] = rng.choice(subjects)
            d["grade"] = rng.choice(cat["grades"])
        if cat["shape"] == "question_gen":
            d["question_count"] = rng.choice(cat["question_counts"])
        if cat["shape"] == "grade":
            d["max_points"] = rng.choice(cat["max_points"])
        drafts.append(d)
    return drafts


def plan_all(common, cats, seed=GLOBAL_SEED, overgenerate=None):
    out = []
    for cat in cats:
        out.extend(plan_category(cat, common, seed, overgenerate))
    # Same category and pack next to each other: the long shared prompt prefix
    # (instructions + facts) is then reused by the server's prefix cache.
    out.sort(key=lambda d: (d["category"], d["pack"], d["draft_id"]))
    return out


SMOKE_REQUIRED = ("question_gen.quiz",)


def smoke_subset(drafts, n=20, per_task=3):
    """A stratified spread of n drafts: at least `per_task` categories from every task
    (so safety.* and the quiz are always tested), then one more category at a time."""
    by_cat, by_task = {}, {}
    for d in drafts:
        by_cat.setdefault(d["category"], []).append(d)
        by_task.setdefault(d["task"], [])
        if d["category"] not in by_task[d["task"]]:
            by_task[d["task"]].append(d["category"])
    picked_cats = [c for c in SMOKE_REQUIRED if c in by_cat]
    for task in sorted(by_task):
        cats = sorted(by_task[task])
        have = [c for c in picked_cats if c in cats]
        # evenly spaced categories of this task
        k = min(per_task, len(cats))
        spread = [cats[round(i * (len(cats) - 1) / max(1, k - 1))] for i in range(k)] if k > 1 else cats[:1]
        for c in spread + cats:
            if len(have) >= k:
                break
            if c not in have:
                have.append(c)
                picked_cats.append(c)
    rest = [c for c in sorted(by_cat) if c not in picked_cats]
    picked_cats += rest
    picked = [by_cat[c][0] for c in picked_cats[:n]]
    k = 1
    while len(picked) < n and k < 50:
        for c in sorted(by_cat):
            if len(picked) >= n:
                break
            if k < len(by_cat[c]):
                picked.append(by_cat[c][k])
        k += 1
    return picked
