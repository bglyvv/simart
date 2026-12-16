"""Training examples with assistant-only labels, built with the model's own chat template.

One example per assistant turn: the prompt is exactly what the model sees when it has
to write that turn (system prompt, earlier turns, and the generation prompt with
thinking switched off), and only the turn's own tokens (its text and the end-of-turn
token) are labelled. Everything else is -100, so the loss is on assistant text only.

Why per turn: Qwen3's template shows an empty <think></think> block before the answer
it is writing, but drops it from earlier answers. One example per turn matches what
the model sees at inference for every turn; one sequence for the whole conversation
could not.

`tokenizer` needs apply_chat_template(messages, tokenize=False, add_generation_prompt=...,
enable_thinking=...) and encode(text, add_special_tokens=False): a Hugging Face tokenizer,
or a small stub in the tests.
"""

IGNORE = -100


class TemplateMismatch(ValueError):
    pass


def _messages(rec):
    return [{"role": m["role"], "content": m["content"]} for m in rec["messages"]]


def render_prompt(tokenizer, messages):
    """The text the model continues: messages (ending with a user turn) + generation prompt, thinking off."""
    return tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=True,
                                         enable_thinking=False)


def turn_target(tokenizer, messages, i):
    """(prompt, target) for assistant turn i: target = the template's own text for that turn."""
    prompt = render_prompt(tokenizer, messages[:i])
    full = tokenizer.apply_chat_template(messages[:i + 1], tokenize=False, add_generation_prompt=False,
                                         enable_thinking=False)
    if not full.startswith(prompt):
        raise TemplateMismatch("the chat template renders the answered turn differently from the generation "
                               "prompt; training and inference would not match")
    target = full[len(prompt):]
    content = messages[i]["content"].strip()
    if not target.lstrip("\n").startswith(content[: min(20, len(content))]) or "<think>" in target:
        raise TemplateMismatch(f"unexpected target text after the generation prompt: {target[:60]!r}")
    return prompt, target


def turn_examples(rec, tokenizer):
    """-> [{"input_ids", "labels", "id", "turn"}], one per assistant turn of the record."""
    msgs = _messages(rec)
    if msgs[0]["role"] != "system":
        raise ValueError(f"{rec.get('id')}: first message must be the system prompt")
    out = []
    for i, m in enumerate(msgs):
        if m["role"] != "assistant":
            continue
        prompt, target = turn_target(tokenizer, msgs, i)
        p_ids = list(tokenizer.encode(prompt, add_special_tokens=False))
        t_ids = list(tokenizer.encode(target, add_special_tokens=False))
        out.append({"id": rec["id"], "turn": i, "input_ids": p_ids + t_ids,
                    "labels": [IGNORE] * len(p_ids) + t_ids})
    return out


def build_examples(records, tokenizer, max_len):
    """-> (examples, too_long ids). An example longer than max_len is dropped, never cut: a cut
    answer would teach the model to stop mid-sentence."""
    examples, too_long = [], []
    for rec in records:
        for ex in turn_examples(rec, tokenizer):
            if len(ex["input_ids"]) > max_len:
                too_long.append(f"{ex['id']}#{ex['turn']}")
            else:
                examples.append(ex)
    return examples, too_long


def length_stats(records, tokenizer):
    lens = sorted(len(ex["input_ids"]) for rec in records for ex in turn_examples(rec, tokenizer))
    if not lens:
        return {"n": 0}
    pick = lambda q: lens[min(len(lens) - 1, int(q * len(lens)))]   # noqa: E731
    return {"n": len(lens), "min": lens[0], "median": pick(0.5), "p95": pick(0.95), "max": lens[-1],
            "tokens": sum(lens)}


def pick_max_len(stats, cap=4096, step=64):
    """Long enough for every example (rounded up), but never above cap."""
    return min(cap, ((stats.get("max", step) + step - 1) // step) * step)


def eval_items(records):
    """Test questions: the conversation up to its last user turn, and the reference answer."""
    items = []
    for rec in records:
        msgs = _messages(rec)
        last = max(i for i, m in enumerate(msgs) if m["role"] == "assistant")
        items.append({"id": rec["id"], "category": rec["category"], "audience": rec["audience"],
                      "system_prompt": rec["system_prompt"], "context": msgs[:last],
                      "reference": msgs[last]["content"]})
    return items


def pad_batch(examples, pad_id):
    """Right-pads input_ids/labels/attention_mask to the longest example (pure Python lists)."""
    n = max(len(e["input_ids"]) for e in examples)
    batch = {"input_ids": [], "labels": [], "attention_mask": []}
    for e in examples:
        k = n - len(e["input_ids"])
        batch["input_ids"].append(e["input_ids"] + [pad_id] * k)
        batch["labels"].append(e["labels"] + [IGNORE] * k)
        batch["attention_mask"].append([1] * len(e["input_ids"]) + [0] * k)
    return batch
