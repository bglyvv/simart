"""Turns a reviewer's short correction instructions into full corrected conversations.

The reviewer wrote instructions instead of full text, for example
  T1: "müəllimin tərəfindən" → "müəllim tərəfindən"; "Sizə təşəkkür edirəm." sil
This module applies only instructions made entirely of the reviewer's own quoted
words. It never writes or rephrases text itself (our own output must not become
training data). Supported pieces, separated by ";" or ".":

  "old" → "new"            replace; "old" must occur exactly once in the scope
  "old" sil / silin         delete; same rule
  "a"/"b" → "c"             each of a, b replaced by c
  ... (hər yerdə)           every occurrence (at least one)
  ... (N yerdə)             exactly N occurrences
  T<n>: / T<n>, T<m>:       scope: exchange n (user turn n + assistant turn n), sticky
                            until the next T marker; without one, the whole conversation
  "full answer"             a bare quoted text replaces an assistant turn: the only one,
                            or the one of exchange n when scoped with T<n>

A row is applied only when every piece applies; otherwise nothing of it is applied
and a short reason is returned.
"""
import re
import unicodedata

QUOTE_PAIRS = {'"': '"', "“": "”", "„": "“", "«": "»", "『": "』", "「": "」"}
ELLIPSIS = {"…", "..."}
QUOTE_WORDS = {"dırnaqları", "dırnaqlar", "dırnaq", "dirnaqlari"}
ARROWS = ("→", "->", "=>", "⇒")
SIL_WORDS = {"sil", "silin", "silinsin", "silinməlidir"}
# any quote mark matches any other: the reviewer often retyped a label's quotes differently
QUOTE_CLASS = "[\"'“”„«»‘’`『』「」]"


class NotApplied(Exception):
    pass


def nfc(s):
    return unicodedata.normalize("NFC", s or "")


def _tokens(text):
    """Quoted strings, arrows, scope markers, modifiers, separators; anything else is free text."""
    text = nfc(text).strip()
    out, i, n = [], 0, len(text)
    while i < n:
        ch = text[i]
        if ch.isspace():
            i += 1
            continue
        after_arrow = bool(out) and out[-1][0] == "ARROW"
        if ch in QUOTE_PAIRS or (ch == "'" and after_arrow):
            close = QUOTE_PAIRS.get(ch, "'")
            j = text.find(close, i + 1)
            if ch == "'":   # a single-quoted new text must end at a separator or the end
                m = re.compile(r"'(?=\s*(?:[;.]|$|\(|T\d))").search(text, i + 1)
                j = m.start() if m else -1
            elif ch == '"' and j == -1:   # pasted text may close a straight quote with a curly one
                j = text.find("”", i + 1)
            if j == -1:
                raise NotApplied("unbalanced quotes")
            out.append(("Q", text[i + 1:j], ch, close))
            i = j + 1
            continue
        arrow = next((a for a in ARROWS if text.startswith(a, i)), None)
        if arrow:
            out.append(("ARROW", arrow))
            i += len(arrow)
            continue
        if ch == "/":
            out.append(("SLASH", "/"))
            i += 1
            continue
        if ch in ";.,":
            out.append(("SEP", ch))
            i += 1
            continue
        m = re.compile(r"T(\d+)((?:\s*(?:,|və|and|&)\s*T\d+)*)\s*:").match(text, i)
        if m:
            nums = [int(x) for x in re.findall(r"\d+", m.group(0))]
            out.append(("SCOPE", nums))
            i = m.end()
            continue
        m = re.compile(r"\(\s*(hər\s+yerdə|her\s+yerde|hamısı|(\d+)\s+yerdə)\s*\)", re.IGNORECASE).match(text, i)
        if m:
            out.append(("MOD", int(m.group(2)) if m.group(2) else "all"))
            i = m.end()
            continue
        m = re.compile(r"(\w+)", re.UNICODE).match(text, i)
        if m and m.group(1).casefold() in QUOTE_WORDS and out and out[-1][0] == "Q":
            i = m.end()          # „…“ dırnaqları → '…': the word only names the quotes
            continue
        if m and m.group(1).casefold() in SIL_WORDS:
            out.append(("SIL", m.group(1)))
            i = m.end()
            continue
        # free text: report a short excerpt
        m = re.compile(r"[^\"“„«;]+").match(text, i)
        frag = (m.group(0) if m else text[i:]).strip()
        raise NotApplied(f"free-text instruction: {frag[:50]}")
    return out


def parse_instruction(text):
    """-> list of pieces: {"scope": [n..] or None, "kind": "replace"|"delete"|"full",
    "olds": [...], "news": [...], "count": 1|"all"|N, "text": full}."""
    toks = _tokens(text)
    pieces, scope, i = [], None, 0

    def quoted_list(k):
        vals = []
        if k >= len(toks) or toks[k][0] != "Q":
            return vals, k
        vals.append(toks[k][1])
        k += 1
        while k + 1 < len(toks) and toks[k][0] == "SLASH" and toks[k + 1][0] == "Q":
            vals.append(toks[k + 1][1])
            k += 2
        return vals, k

    while i < len(toks):
        kind, val = toks[i][:2]
        if kind == "SEP":
            i += 1
            continue
        if kind == "SCOPE":
            scope = val
            i += 1
            continue
        if kind != "Q":
            raise NotApplied(f"unexpected {val!r} (expected a quoted text)")
        start = i
        olds, i = quoted_list(i)
        count = 1
        if i < len(toks) and toks[i][0] == "ARROW":
            news, i = quoted_list(i + 1)
            if not news:
                raise NotApplied("arrow without a quoted new text")
            if len(news) not in (1, len(olds)):
                raise NotApplied("old/new lists of different lengths")
            piece = {"kind": "replace", "olds": olds, "news": news if len(news) == len(olds) else news * len(olds)}
            if olds == news[:1] and len(olds) == 1 and olds[0] in ELLIPSIS:
                # „…“ → '…': change the quote marks around every quoted label, keep the words
                piece = {"kind": "requote", "olds": [], "news": [],
                         "from": toks[start][2:], "to": toks[i - 1][2:]}
        elif i < len(toks) and toks[i][0] == "SIL":
            i += 1
            piece = {"kind": "delete", "olds": olds, "news": [""] * len(olds)}
        else:
            if len(olds) != 1:
                raise NotApplied("several quoted texts without → or sil")
            piece = {"kind": "full", "olds": [], "news": olds}
        if i < len(toks) and toks[i][0] == "MOD":
            if piece["kind"] == "full":
                raise NotApplied("a count marker after a full text")
            count = toks[i][1]
            i += 1
        if i < len(toks) and toks[i][0] not in ("SEP", "SCOPE"):
            raise NotApplied(f"unexpected {toks[i][1]!r} after a piece")
        piece.update(scope=scope, count=count)
        pieces.append(piece)
    if not pieces:
        raise NotApplied("empty instruction")
    return pieces


def _char_pattern(text):
    out = []
    for ch in text.strip():
        if ch in "\"“”„«»『』「」":
            out.append(QUOTE_CLASS)
        elif ch in "'‘’`":
            out.append(QUOTE_CLASS)
        elif ch.isspace():
            if not out or out[-1] != r"\s+":
                out.append(r"\s+")
        else:
            out.append(re.escape(ch))
    return "".join(out)


ELLIPSIS_RE = re.compile(r"\s*(?:\.\.\.|…)\s*")


def _patterns(old):
    """Candidate regexes for the old text, tried in order: whole words, then any substring,
    then (only if the reviewer shortened it with "...") a span from the first part to the last."""
    body = _char_pattern(old)
    pre = r"(?<!\w)" if re.match(r"\w", old.strip()) else ""
    post = r"(?!\w)" if re.search(r"\w$", old.strip()) else ""
    pats = [re.compile(pre + body + post), re.compile(body)]
    parts = [x for x in ELLIPSIS_RE.split(old.strip())]
    if len(parts) == 2 and all(x.strip() for x in parts):
        pats.append(re.compile(_char_pattern(parts[0]) + r"[^\n]*?" + _char_pattern(parts[1])))
    return pats


def _tidy_after_delete(s, pos):
    """Only the join point of a deletion: no double space, no space before punctuation, no blank-line pile-up."""
    left, right = s[:pos], s[pos:]
    if left.endswith((" ", "\t")) and right.startswith((" ", "\t")):
        right = right.lstrip(" \t")
    if left.endswith((" ", "\t")) and right[:1] in (".", ",", ";", ":", "!", "?", ")"):
        left = left.rstrip(" \t")
    if left.endswith("\n") and right.startswith((" ", "\t")):
        right = right.lstrip(" \t")
    if not left.strip() and right[:1] in (" ", "\t", "\n"):
        right = right.lstrip()
    return re.sub(r"\n{3,}", "\n\n", left + right)


def exchange_index(turns):
    """Exchange number (1-based) of each turn: T<n> = the n-th user turn and the answer to it.
    Checked on the reviewed sheet: 107 of 111 scoped quotes match uniquely this way, 2 by message number."""
    out, ex = [], 0
    for t in turns:
        if t["role"] == "user":
            ex += 1
        out.append(max(ex, 1))
    return out


def _count_ok(want, n, where, old):
    if n == 0:
        return f"old text not found in {where}: \"{old[:40]}\""
    if want == 1 and n > 1:
        return f"ambiguous: {n} matches in {where}: \"{old[:40]}\""
    if isinstance(want, int) and want > 1 and n != want:
        return f"expected {want} matches, found {n} in {where}: \"{old[:40]}\""
    return None


def apply_instruction(turns, text):
    """turns: [{role, content}] without the system message. Returns new turns or raises NotApplied.
    Every quoted old text is looked up in the ORIGINAL conversation (the reviewer read that one);
    an edit inside a longer edit's span is covered by it; partly overlapping edits are refused."""
    pieces = parse_instruction(text)
    turns = [{"role": t["role"], "content": nfc(t["content"])} for t in turns]
    ex = exchange_index(turns)
    n_ex = max(ex) if ex else 0
    assistants = [k for k, t in enumerate(turns) if t["role"] == "assistant"]
    full = {}                      # turn index -> new full text
    checks = []                    # (count wanted, where, label) per quoted old text and scope
    edits = []                     # (turn, start, end, new, piece no)
    for no, p in enumerate(pieces):
        scope = p["scope"]
        if scope and any(s < 1 or s > n_ex for s in scope):
            raise NotApplied(f"T{max(scope)} but the conversation has {n_ex} exchange(s)")
        if p["kind"] == "requote":
            (o1, c1), (o2, c2) = p["from"], p["to"]
            if (o1, c1) == (o2, c2):
                raise NotApplied("quote change to the same marks")
            pat = re.compile(re.escape(o1) + r"([^\n" + re.escape(o1 + c1) + r"]{1,80})" + re.escape(c1))
            idx = [k for k in range(len(turns)) if not scope or ex[k] in scope]
            hits = [(k, m.start(), m.end(), o2 + m.group(1) + c2) for k in idx for m in pat.finditer(turns[k]["content"])]
            if not hits:
                raise NotApplied(f"no {o1}…{c1} quotes found")
            edits += [(k, a, b, new, no, "requote", None) for k, a, b, new in hits]
            continue
        if p["kind"] == "full":
            if scope:
                if len(scope) != 1:
                    raise NotApplied("a full text with several T scopes")
                targets = [k for k in assistants if ex[k] == scope[0]]
            else:
                if len(assistants) != 1:
                    raise NotApplied(f"bare full text, but {len(assistants)} assistant turns (which one?)")
                targets = assistants
            if len(targets) != 1:
                raise NotApplied(f"no assistant turn in T{scope[0]}")
            new = p["news"][0].strip()
            if not new:
                raise NotApplied("empty full text")
            if targets[0] in full:
                raise NotApplied("two full texts for one turn")
            full[targets[0]] = new
            continue
        # with several T scopes (T1, T2: ...) the count applies to each scoped exchange
        groups = [[k for k in range(len(turns)) if ex[k] == s] for s in scope] if scope and len(scope) > 1 \
            else [[k for k in range(len(turns)) if not scope or ex[k] in scope]]
        # "a"/"b" → "c" lists alternatives: together they must meet the count;
        # "a"/"b" → "c"/"d" pairs them: each pair must
        alternatives = len(p["olds"]) > 1 and len(set(p["news"])) == 1
        sets = [list(zip(p["olds"], p["news"]))] if alternatives else [[x] for x in zip(p["olds"], p["news"])]
        for pairs in sets:
            if any(not old.strip() for old, _ in pairs):
                raise NotApplied("empty quoted old text")
            label = "/".join(old for old, _ in pairs)
            for g in groups:
                where = f"T{ex[g[0]]}" if scope else "the conversation"
                found = []
                for old, new in pairs:
                    for pat in _patterns(old):
                        hits = [(k, m.start(), m.end(), new) for k in g for m in pat.finditer(turns[k]["content"])]
                        if hits:
                            break
                    found += hits
                if not found:
                    raise NotApplied(f"old text not found in {where}: \"{label[:40]}\"")
                checks.append((p["count"], where, label))
                edits += [(k, a, b, new, no, p["count"], len(checks) - 1) for k, a, b, new in found]
    # drop edits covered by a longer edit of another piece; refuse partial overlaps
    def covers(o, e):
        """o's span holds e's: strictly longer, or the same span where o is an explicit edit and e a quote change."""
        if o is e or o[0] != e[0] or not (o[1] <= e[1] and e[2] <= o[2]):
            return False
        return (o[2] - o[1]) > (e[2] - e[1]) or (e[5] == "requote" and o[5] != "requote")

    keep = []
    for e in edits:
        k = e[0]
        if k in full:
            if e[5] in ("all", "requote"):
                continue      # "everywhere" edits skip a turn the reviewer rewrote in full
            raise NotApplied("a full text and other edits for the same turn")
        if any(covers(o, e) for o in edits):
            continue
        keep.append(e)
    # counts are checked on the matches left after covering: "saət" inside a longer edited phrase
    # doesn't make a second "saət" ambiguous
    for c, (want, where, label) in enumerate(checks):
        n = sum(1 for e in keep if e[6] == c)
        if n:
            err = _count_ok(want, n, where, label)
            if err:
                raise NotApplied(err)
    keep.sort(key=lambda e: (e[0], e[1]))
    for x, y in zip(keep, keep[1:]):
        if x[0] == y[0] and y[1] < x[2]:
            raise NotApplied("overlapping edits")
    for k, a, b, new, *_ in sorted(keep, key=lambda e: (e[0], -e[1])):
        s = turns[k]["content"]
        s = s[:a] + new + s[b:]
        if not new:
            s = _tidy_after_delete(s, a)
        turns[k]["content"] = s
    for k, new in full.items():
        turns[k]["content"] = new
    for t in turns:
        t["content"] = t["content"].strip()
        if not t["content"]:
            raise NotApplied("a turn became empty")
    return turns
