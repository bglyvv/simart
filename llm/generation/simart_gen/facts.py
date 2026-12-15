"""Pulls sections out of the fact sheets (llm/knowledge/*.md) and SAFETY.md.

A selector is "<path relative to llm/>#<heading text>":
  - "knowledge/family.md#1. Habits" picks the first heading containing that
    text (case-insensitive), with everything under it down to the next
    heading of the same or a higher level;
  - "knowledge/family.md#*What it does NOT do" (leading *) picks every
    matching heading, each labelled with its parent heading.

Sample/example question-and-answer sections, and notes about CLAUDE.md, are
always cut out. Those Q&A pairs were written by Claude, so they must not
reach the generator as examples; only the plain facts go in.
"""
import re

from . import LLM_DIR, FORBIDDEN_INPUTS

HEADING_RE = re.compile(r"^(#{1,6})\s+(.*\S)\s*$")
EXCLUDE_RE = re.compile(r"\bquestions\b|claude\.md|older text", re.IGNORECASE)

GOLD_REF_RE = re.compile(r"\s*\(see `?(gold|example)\.jsonl`?[^)]*\)")

# A paragraph, list item, table row or heading starts a new unit.
UNIT_START_RE = re.compile(r"^\s*(- |\* |\d+\. |\||#)")
CLAUDE_PAREN_RE = re.compile(r"\s*\([^()]*CLAUDE\.md[^()]*\)")


def drop_units(lines, pattern):
    """Drops every paragraph, list item or table row whose text matches pattern."""
    out, unit = [], []

    def flush():
        if unit:
            if not pattern.search("\n".join(unit)):
                out.extend(unit)
            unit.clear()

    for line in lines:
        if not line.strip():
            flush()
            out.append(line)
        elif UNIT_START_RE.match(line) and not line.lstrip().startswith("#"):
            flush()
            unit.append(line)
        elif line.lstrip().startswith("#"):
            flush()
            out.append(line)
        else:
            unit.append(line)
    flush()
    clean = []
    for line in out:
        if line.strip() or (clean and clean[-1].strip()):
            clean.append(line)
    return clean


# Teacher and admin routes: the assistant talks only with children and parents, so the units of
# fact text that tell someone to open these screens are left out of the generator's FACTS.
STAFF_ROUTE_RE = re.compile(r"(?<![\w/])/(muellim|admin)(?![\w-])|(?<![\w/])/(muellim|admin)/")


def drop_staff_routes(text):
    return "\n".join(drop_units(text.split("\n"), STAFF_ROUTE_RE))


def drop_claude_notes(lines):
    """Removes notes about CLAUDE.md (the project's handoff notes) from fact text:
    a parenthetical that mentions it is cut out; any paragraph, list item or table
    row that still mentions it is dropped. The fact sheets themselves are unchanged."""
    out, unit = [], []

    def flush():
        if unit:
            text = CLAUDE_PAREN_RE.sub("", "\n".join(unit))
            if "claude.md" not in text.casefold():
                out.extend(text.split("\n"))
            unit.clear()

    for line in lines:
        if not line.strip():
            flush()
            out.append(line)
        elif UNIT_START_RE.match(line):
            flush()
            unit.append(line)
        else:
            unit.append(line)
    flush()
    # collapse the blank lines left behind
    clean = []
    for line in out:
        if line.strip() or (clean and clean[-1].strip()):
            clean.append(line)
    return clean


_cache = {}


def _sections(relpath):
    if relpath in _cache:
        return _cache[relpath]
    if any(relpath.endswith(f) for f in FORBIDDEN_INPUTS):
        raise ValueError(f"{relpath} is a Claude-written style reference and must not be used")
    lines = (LLM_DIR / relpath).read_text(encoding="utf-8").splitlines()
    heads = []
    for i, line in enumerate(lines):
        m = HEADING_RE.match(line)
        if m:
            heads.append((i, len(m.group(1)), m.group(2)))
    secs = []
    for k, (i, level, title) in enumerate(heads):
        end = len(lines)
        for j, lv, _ in heads[k + 1:]:
            if lv <= level:
                end = j
                break
        parent = None
        for i2, lv2, t2 in reversed(heads[:k]):
            if lv2 < level:
                parent = t2
                break
        secs.append({"start": i, "end": end, "level": level, "title": title, "parent": parent})
    _cache[relpath] = (lines, secs)
    return lines, secs


def _render(lines, secs, sec):
    """Section text with excluded subsections removed."""
    keep = [True] * (sec["end"] - sec["start"])
    for s in secs:
        if sec["start"] < s["start"] < sec["end"] and EXCLUDE_RE.search(s["title"]):
            for n in range(s["start"], min(s["end"], sec["end"])):
                keep[n - sec["start"]] = False
    body = [lines[n] for n in range(sec["start"], sec["end"]) if keep[n - sec["start"]]]
    # Pointers to the Claude-written style examples are dropped: the generator never sees them.
    body = [GOLD_REF_RE.sub("", line) for line in body]
    body = drop_claude_notes(body)
    while body and not body[-1].strip() or body and body[-1].strip() == "---":
        body.pop()
    return "\n".join(body)


def select(selector):
    """Returns a list of (ref, text) for one selector. Raises if nothing matches."""
    relpath, _, title = selector.partition("#")
    many = title.startswith("*")
    title = title.lstrip("*").strip().casefold()
    lines, secs = _sections(relpath)
    found = [s for s in secs if title in s["title"].casefold()]
    if not found:
        raise ValueError(f"fact selector matched nothing: {selector}")
    if not many:
        found = found[:1]
    out = []
    for s in found:
        if EXCLUDE_RE.search(s["title"]):
            raise ValueError(f"fact selector points at an excluded Q&A/notes section: {selector}")
        label = f"{s['parent']} > {s['title']}" if many and s["parent"] else s["title"]
        out.append((f"llm/{relpath} § {label}", _render(lines, secs, s)))
    return out


def gather(selectors, cap=None):
    """Joins several selectors into one FACTS text. Returns (text, refs)."""
    parts, refs = [], []
    for sel in selectors:
        for ref, text in select(sel):
            if ref in refs:
                continue
            refs.append(ref)
            parts.append(f"<<{ref}>>\n{text}")
    text = "\n\n".join(parts)
    if cap and len(text) > cap:
        raise ValueError(f"facts too long ({len(text)} > {cap} chars) for {selectors}; split into packs")
    return text, refs


def knowledge_corpus():
    """All fact-sheet text, for the app-help hallucination guard."""
    return "\n".join(p.read_text(encoding="utf-8") for p in sorted((LLM_DIR / "knowledge").glob("*.md")))


# UI texts in the fact sheets carry placeholders (<sinif>, {Ad}, <title>). The generator copied them into
# answers, so in the prompt they become plain English descriptions in square brackets; the generator is told
# to put a real value there. (The validator still rejects a copied placeholder, and "[the ...]" text.)
PLACEHOLDER_WORDS = {
    "the item's name": ["title"], "a name": ["ad", "name", "yeni ad"], "the old name": ["köhnə ad"],
    "a date": ["date"], "a number": ["n", "k", "total", "done"], "the level": ["level", "tier"],
    "the game's name": ["game"], "the age": ["yaş"], "the class name": ["sinif", "class"],
    "the reward's name": ["reward"], "the XP amount": ["xp"], "the amount in AZN": ["azn"],
    "the video's title": ["video title", "video"], "the skill": ["skill"], "the points": ["bal", "maks"],
    "the PIN": ["pin"], "the code": ["kod"], "the child's name": ["uşaq", "child"],
    "the teacher's name": ["müəllim", "teacher", "teacher name"], "the question": ["sual"],
    "the topic": ["mövzu", "topic"], "the campaign": ["campaign"], "the limit": ["threshold"],
    "the avatar": ["emoji", "avatar"], "the reason": ["reason"], "the site": ["site"], "the version": ["version"],
    "the period": ["period", "previous period"], "an id": ["id", "childid", "familyid", "examid", "attemptid"],
}
_PH_LOOKUP = {w: desc for desc, words in PLACEHOLDER_WORDS.items() for w in words}
UI_PLACEHOLDER_RE = re.compile(r"<([^\W\d][\w ]{0,28})>|\{([^\W\d][\w ]{0,28})\}")


def describe_placeholders(text):
    """'Mükafat təsdiqləndi: <title>' -> 'Mükafat təsdiqləndi: [the item's name]'."""
    def sub(m):
        key = (m.group(1) or m.group(2)).strip().casefold()
        return f"[{_PH_LOOKUP.get(key, 'a value')}]"
    return UI_PLACEHOLDER_RE.sub(sub, text)
