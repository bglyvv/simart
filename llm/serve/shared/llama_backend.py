"""The GGUF model on CPU through llama-cpp-python, used by the Hugging Face Space and the Kaggle check.

stream(messages) yields ("token", text) pieces and finally ("end", (text, finish_reason, seconds)), the protocol
serve_core.stream_events expects. Decoding follows the eval:
  - the prompt is the training/eval prompt: simart_ft.chat.render_prompt with Qwen3's template and thinking
    off (StubTokenizer copies that template; the Kaggle notebook checks it against the real tokenizer on all
    118 test prompts), tokenized with special tokens and no BOS (Qwen3 has none);
  - greedy, at most 400 new tokens, stop at <|im_end|>;
  - repetition_penalty 1.1 and no_repeat_ngram_size 24 as in transformers (hf_decoding.py), with llama.cpp's
    own repeat penalty off. exact=False uses llama.cpp's repeat_penalty 1.1 (last 64 tokens only) instead,
    as a fallback if the logits processors ever fail; the loop guard covers the rest.

Speed: each audience's system prompt is evaluated once and its state kept (prefix_states), so a question only
pays for the fact block and the question (llama-cpp-python reuses the longest matching prefix).
"""
import pathlib
import sys
import threading
import time

SHARED_DIR = pathlib.Path(__file__).resolve().parent
if str(SHARED_DIR) not in sys.path:
    sys.path.insert(0, str(SHARED_DIR))

import hf_decoding  # noqa: E402
import serve_core  # noqa: E402
from simart_ft.chat import render_prompt  # noqa: E402
from simart_ft.fake import StubTokenizer  # noqa: E402

STOP = ["<|im_end|>", "<|endoftext|>"]
TEMPLATE = StubTokenizer()


def prompt_text(messages):
    return render_prompt(TEMPLATE, messages)


class LlamaBackend:
    def __init__(self, llm, exact=True, max_ctx=None, log=print):
        """llm: a llama_cpp.Llama (or a fake with tokenize/create_completion/save_state/load_state/n_ctx)."""
        self.llm = llm
        self.exact = exact
        self.log = log
        self.max_ctx = max_ctx or llm.n_ctx()
        self.prefix_states = {}
        self.lock = threading.Lock()     # llama.cpp contexts are not thread-safe; the queue already serialises
        self.last_stats = {}

    @classmethod
    def load(cls, model_path, n_threads=2, n_ctx=6144, exact=True, log=print):
        from llama_cpp import Llama
        llm = Llama(model_path=str(model_path), n_ctx=n_ctx, n_threads=n_threads, n_threads_batch=n_threads,
                    n_batch=512, use_mmap=True, verbose=False)
        return cls(llm, exact=exact, log=log)

    def tokens(self, text):
        return self.llm.tokenize(text.encode("utf-8"), add_bos=False, special=True)

    def warm_prefixes(self):
        """Evaluates each audience's system prompt once and keeps the state (a few seconds to minutes on CPU)."""
        for key in serve_core.AUDIENCES:      # the child prompt names the age band, so one per audience
            if key in self.prefix_states:
                continue
            text = "<|im_start|>system\n" + serve_core.system_prompt(key).rstrip()
            t = time.time()
            with self.lock:
                self.llm.reset()
                self.llm.eval(self.tokens(text))
                self.prefix_states[key] = self.llm.save_state()
            self.log(f"prefix for {key} ready in {time.time() - t:.0f} s")

    def _settings(self):
        g = serve_core.GENERATION
        kw = {"max_tokens": g["max_new_tokens"], "temperature": 0.0, "top_k": 1, "top_p": 1.0, "min_p": 0.0,
              "stop": STOP, "stream": True}
        if self.exact:
            from llama_cpp import LogitsProcessorList
            kw["repeat_penalty"] = 1.0
            kw["logits_processor"] = LogitsProcessorList(
                hf_decoding.processors(g["repetition_penalty"], g["no_repeat_ngram_size"]))
        else:
            kw["repeat_penalty"] = g["repetition_penalty"]
        return kw

    def stream(self, messages, audience=None):
        prompt = self.tokens(prompt_text(messages))
        g = serve_core.GENERATION
        if len(prompt) + g["max_new_tokens"] > self.max_ctx:
            raise ValueError(f"prompt too long: {len(prompt)} tokens")
        parts, fin = [], None
        with self.lock:
            state = self.prefix_states.get(audience)
            if state is not None:
                self.llm.load_state(state)
            t0 = time.time()
            first = None
            for chunk in self.llm.create_completion(prompt=prompt, **self._settings()):
                ch = chunk["choices"][0]
                if ch.get("text"):
                    if first is None:
                        first = time.time()
                    parts.append(ch["text"])
                    yield ("token", ch["text"])
                if ch.get("finish_reason"):
                    fin = ch["finish_reason"]
            end = time.time()
        text = "".join(parts).strip()
        n_out = len(self.tokens(text)) if text else 0
        first = first or end
        self.last_stats = {"prompt_tokens": len(prompt), "answer_tokens": n_out,
                           "seconds_to_first_token": round(first - t0, 2), "seconds": round(end - t0, 2),
                           "answer_tokens_per_s": round(max(0, n_out - 1) / max(1e-6, end - first), 2)}
        yield ("end", (text, "length" if fin == "length" else "stop", end - t0))
