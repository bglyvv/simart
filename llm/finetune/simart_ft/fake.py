"""Stand-ins used on the Mac (tests and the notebook's fake backend): no torch, no downloads.

StubTokenizer copies the parts of Qwen3's chat template that matter for training
(ChatML turns; with thinking off, an empty <think></think> block before the answer being
written, none before earlier answers) and tokenizes one character per token, so label
masks can be checked character by character.
"""


class StubTokenizer:
    eos_token = "<|im_end|>"
    pad_token = "<|endoftext|>"
    pad_token_id = 0

    def apply_chat_template(self, messages, tokenize=False, add_generation_prompt=False, enable_thinking=True):
        assert not tokenize
        last_query = max(i for i, m in enumerate(messages) if m["role"] == "user")
        out = []
        for i, m in enumerate(messages):
            if m["role"] == "assistant" and i > last_query and i == len(messages) - 1:
                out.append("<|im_start|>assistant\n<think>\n\n</think>\n\n" + m["content"].lstrip("\n") + "<|im_end|>\n")
            else:
                out.append(f"<|im_start|>{m['role']}\n{m['content']}<|im_end|>\n")
        if add_generation_prompt:
            out.append("<|im_start|>assistant\n" + ("" if enable_thinking else "<think>\n\n</think>\n\n"))
        return "".join(out)

    def encode(self, text, add_special_tokens=False):
        return [ord(c) for c in text]

    def decode(self, ids):
        return "".join(chr(i) for i in ids)


FAKE_ANSWERS = {   # placeholders for testing the notebook, obviously not answers
    "base": "SAXTA cavab: əsas model (fake backend), yoxlama üçündür.",
    "tuned": "SAXTA cavab: öyrədilmiş model (fake backend), yoxlama üçündür.",
    "base_facts": "SAXTA cavab: əsas model faktlarla (fake backend), yoxlama üçündür.",
    "tuned_facts": "SAXTA cavab: öyrədilmiş model faktlarla (fake backend), yoxlama üçündür.",
}
