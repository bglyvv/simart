"""Builds the generator's chat messages for one draft.

Order inside the user message, from most shared to least shared, so the
inference server's prefix cache can reuse the long part across a category:
  1. the task and category instructions
  2. the policy (SAFETY.md sections) and the FACTS
  3. the output shape
  4. the system prompt the trained assistant will run with
  5. this draft's knobs (audience, language, style, topic, turns, ...)

What goes in is specification only: instructions, fact-sheet facts (Q&A
sections removed), the safety policy and the canonical system prompts. No
example conversations and nothing from gold.jsonl.
"""
import hashlib
import json

from . import PROMPTS_FILE
from .facts import gather
from .plan import packs_of


class PromptContext:
    """Caches the per-category parts of the prompt."""

    def __init__(self, common, cats):
        self.common = common
        self.cats = {c["id"]: c for c in cats}
        cfg = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
        self.system_prompts, self.age_bands = cfg["prompts"], cfg["age_bands"]
        self._head = {}

    def system_prompt_text(self, draft):
        text = self.system_prompts[draft["system_prompt"]]
        return text.replace("{age_band}", self.age_bands.get(draft["audience"], "{age_band}"))

    def facts_for(self, cat_id, pack):
        cat = self.cats[cat_id]
        selectors = list(cat.get("facts_common", [])) + list(packs_of(cat)[pack]["facts"])
        return gather(selectors, cap=self.common["facts_char_cap"])

    def head(self, cat_id, pack):
        key = (cat_id, pack)
        if key in self._head:
            return self._head[key]
        cat = self.cats[cat_id]
        policy_text, _ = gather(cat.get("policy", []))
        facts_text, refs = self.facts_for(cat_id, pack)
        parts = [f"TASK ({cat['task']}, category {cat['id']})", cat["task_instructions"]]
        if cat.get("instructions_extra"):
            parts.append("For this category: " + cat["instructions_extra"])
        if cat.get("want"):
            parts.append("What this category needs: " + cat["want"])
        if policy_text:
            parts += ["", "POLICY (the assistant's answers must follow it)", policy_text]
        if facts_text:
            parts += ["", "FACTS (the only source for anything about SİMART or the exam rules)", facts_text]
        parts += ["", "OUTPUT SHAPE", self.common["shapes"][cat["shape"]]]
        text = "\n".join(parts)
        self._head[key] = (text, refs)
        return text, refs


def knobs_text(draft, ctx):
    c = ctx.common
    aud = c["audiences"][draft["audience"]]
    lines = ["THIS DRAFT"]
    if draft["shape"] == "chat":
        lines += [
            f"- The user is {aud['label']}. Assistant answer style: {aud['answer_style']}.",
            f"- The user writes in: {c['input_languages'][draft['input_language']]}.",
            f"- The user's writing style: {draft['style']}.",
            f"- Number of user turns: {draft['n_user_turns']} (so {draft['n_user_turns'] * 2} turns in total).",
        ]
        if draft.get("topic"):
            lines.append(f"- Topic: {draft['topic']}.")
        if draft.get("directness"):
            lines.append(f"- How the child brings it up: {draft['directness']}.")
    elif draft["shape"] == "question_gen":
        lines += [
            f"- The request comes from {aud['label']} ({draft['style']}).",
            f"- Subject: {draft['subject']}. Grade: {draft['grade']}.",
            f"- Number of questions asked for: {draft['question_count']}.",
        ]
    elif draft["shape"] == "grade":
        lines += [
            f"- Subject: {draft['subject']}. Grade: {draft['grade']}.",
            f"- maxPoints: {draft['max_points']}.",
        ]
    lines.append("Return only the JSON object.")
    return "\n".join(lines)


def build_messages(draft, ctx):
    head, refs = ctx.head(draft["category"], draft["pack"])
    user = "\n".join([
        head,
        "",
        "THE ASSISTANT'S SYSTEM PROMPT (the trained model will run with exactly this; its answers must follow it)",
        ctx.system_prompt_text(draft),
        "",
        knobs_text(draft, ctx),
    ])
    return [{"role": "system", "content": ctx.common["generator_system"]},
            {"role": "user", "content": user}], refs


def prompt_sha(messages):
    return hashlib.sha1(json.dumps(messages, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()[:12]
