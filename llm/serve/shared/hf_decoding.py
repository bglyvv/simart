"""The eval's two anti-loop rules from Hugging Face transformers, as llama-cpp-python logits processors.

The test answers were generated with transformers' generate(repetition_penalty=1.1, no_repeat_ngram_size=24,
greedy). llama.cpp has its own repeat penalty, but it only looks at the last `repeat_last_n` tokens (64 by
default), and it has no no_repeat_ngram rule at all. These two classes copy transformers' rules exactly:

  RepetitionPenalty  (transformers RepetitionPenaltyLogitsProcessor): every token id that appears anywhere
      in the prompt or the answer so far gets its logit divided by p if positive, multiplied by p if negative.
  NoRepeatNGram      (transformers NoRepeatNGramLogitsProcessor): a token that would complete an n-token
      sequence already present in the prompt or the answer so far is forbidden (-inf).

llama-cpp-python calls a processor as processor(input_ids, scores) before sampling, with every token
evaluated so far (prompt and answer) and the next-token logits; it must return the scores. Greedy decoding
then takes the highest. Both classes keep their state across calls of one request and update it
incrementally, so each step costs only the new tokens. Pure Python: input_ids and scores may be numpy
arrays (llama-cpp-python) or lists (the Mac tests). Make new ones for every request.
"""
NEG_INF = float("-inf")


class RepetitionPenalty:
    def __init__(self, penalty):
        if penalty <= 0:
            raise ValueError("penalty must be positive")
        self.p = float(penalty)
        self.seen = set()
        self.n = 0

    def __call__(self, input_ids, scores):
        ids = input_ids[self.n:]
        self.seen.update(int(t) for t in ids)
        self.n = len(input_ids)
        p = self.p
        for t in self.seen:
            s = scores[t]
            scores[t] = s * p if s < 0 else s / p
        return scores


class NoRepeatNGram:
    def __init__(self, n):
        if n < 1:
            raise ValueError("n must be at least 1")
        self.size = int(n)
        self.next_of = {}     # (n-1 tokens) -> tokens that followed them
        self.ids = []
        self.done = 0         # n-grams starting before this index are indexed

    def __call__(self, input_ids, scores):
        n = self.size
        self.ids.extend(int(t) for t in input_ids[len(self.ids):])
        ids = self.ids
        if len(ids) + 1 < n:
            return scores
        for i in range(self.done, len(ids) - n + 1):
            self.next_of.setdefault(tuple(ids[i:i + n - 1]), set()).add(ids[i + n - 1])
        self.done = max(self.done, len(ids) - n + 1)
        for t in self.next_of.get(tuple(ids[len(ids) - n + 1:]) if n > 1 else (), ()):
            scores[t] = NEG_INF
        return scores


def processors(repetition_penalty, no_repeat_ngram_size):
    out = []
    if repetition_penalty and repetition_penalty != 1.0:
        out.append(RepetitionPenalty(repetition_penalty))
    if no_repeat_ngram_size:
        out.append(NoRepeatNGram(no_repeat_ngram_size))
    return out
