"""Fact-sheet retrieval at answer time (stdlib only, no downloads).

The app's fact sheets (llm/knowledge/*.md) are split into sections by heading, cleaned of anything that
shouldn't reach a user (see EXCLUDE_SECTIONS and the line filters), and indexed with BM25 over normalised
words. At answer time the question's top sections, within a character budget, are added to the system
prompt (facts_block / with_facts). Nothing here is training text: the sheets are reference notes and the
added instruction line is prompt text.

  python3 -I llm/finetune/simart_ft/retrieve.py recall     recall@k on the split (tune on train, report test)
  python3 -I llm/finetune/simart_ft/retrieve.py excluded   what is left out of the index, and why
  python3 -I llm/finetune/simart_ft/retrieve.py ask "sual"  top sections for one question

Normalisation: NFC, lower case (İ -> i), and optionally the Azerbaijani letters folded to ASCII
(ə->e, ı->i, ö->o, ü->u, ş->s, ç->c, ğ->g), so "sinifden cixmaq" finds "Sinifdən çıx". Optional light
stemming = keep the first STEM_LEN letters of a word (Azerbaijani adds suffixes, never prefixes).
"""
import json
import math
import pathlib
import re
import sys
import unicodedata
from collections import Counter

_FT = str(pathlib.Path(__file__).resolve().parent.parent)
if _FT not in sys.path:
    sys.path.insert(0, _FT)
from simart_ft import LLM_DIR  # noqa: E402

KNOWLEDGE_DIR = LLM_DIR / "knowledge"

# ------------------------------------------------------------------ what stays out of the index
# (file, heading regex) -> reason. A matching heading drops that section and everything under it.
EXCLUDE_SECTIONS = [
    ("*", r"^#\s", "sheet intro: source files and code paths"),
    ("*", r"differences? from|notes on claude\.md|difference from older text|difference between ui and backend",
     "differences between the code and CLAUDE.md / older notes (internal)"),
    ("*", r"sample questions|example questions|questions and answers|realistic questions|visitor questions",
     "sample Q&A (ready-made answers, not facts; the model would copy them)"),
    ("*", r"known gaps|uncertain|not verified", "known gaps, bugs and unverified notes"),
    ("chat.md", r"^## 9\. live updates", "long-poll and connection internals"),
    ("content.md", r"^## 9\. admin", "admin content management (staff only)"),
    ("dashboard.md", r"^## 12\. teacher panel|^## 13\. partner panel|^## 14\. admin panel", "staff panels"),
    ("exam.md", r"^## 2\. question data shape", "data shape for generated questions (code)"),
    ("exam.md", r"^## 3\. exam lifecycle for authors", "authoring (teachers and admin only)"),
    ("exam.md", r"^### teacher side", "teacher class management (staff only)"),
    ("exam.md", r"^## 5\. assigning an exam", "assigning exams (teachers and admin only)"),
    ("exam.md", r"^## 9\. hand grading|^## 10\. results view for authors", "grading and results for authors (staff)"),
    ("exam.md", r"^### authoring|^### hosting", "quiz authoring and hosting (staff only)"),
    ("family.md", r"^### child ownership", "server ownership checks (code)"),
    ("identity.md", r"^### tokens|^### password storage", "tokens and password hashing (code)"),
    ("identity.md", r"^## 8\. teacher accounts|^## 9\. partner and admin logins|^## 10\. deactivated accounts",
     "teacher, partner and admin accounts (staff only)"),
    ("lesson.md", r"^## 1\. teacher starts a lesson", "teacher-only steps"),
    ("partners.md", r"^## 2\. the partner panel|^## 3\. reward proposals", "partner panel and proposals (staff only)"),
]
# Parts of excluded sections that families do need, kept with only the chosen items (a "- " item with its
# continuation lines, chosen by how it starts) and under a fixed title, so the bundle copy indexes the same:
# (file, heading regex, title, item-start regex, extra substitutions)
INCLUDE_PARTS = [
    ("exam.md", r"^### 2\.2 question object", "Exams › Question types",
     r"^- (`?single|`?multiple|`?open|options:|points \(exams\)|there is no field)",
     [(r'\s*\((?:error\s*)?"[^"]*"\)', ""), (r" with `isCorrect: true`", ""), (r"\s*\(`\w+`\)", ""),
      (r"\*\*exactly one\*\* option", "exactly one correct option"), (r"\*\*(.+?)\*\*", r"\1"),
      (r'In a quiz: "[^"]*"', "Not in a quiz.")]),
    # the partner panel's "does NOT do" list: only the two items that answer a family's question
    ("partners.md", r"^### what the app does not do", "Vouchers › At the partner › What the app does NOT do",
     r"^- (no undo of|the partner cannot see)", []),
]
# single lines (with their indented continuation) dropped inside kept sections
EXCLUDE_LINE_RE = re.compile(r"/admin\b|/muellim|/partners\b|claude\.md|\bcommit\b|\bbugs?\b|developer wording|"
                             r"\btokens?\b|\bLLM\b|assistant service", re.I)
API_RE = re.compile(r"(?:(?:GET|POST|PUT|PATCH|DELETE)\s+)?/api/[\w/{}:.?=&-]*")
EMPTY_PAREN_RE = re.compile(r"\s*\(\s*(?:in|see|from|via|by)?\s*[,;:]?\s*\)")
# code references removed from the text that stays: (`pages/X.tsx`), `backend/...`, `useAppStore`, ...
CODE_PAREN_RE = re.compile(r"\s*\((?:[^()]*`[^`]*(?:\.\w{2,4}|/)[^`]*`[^()]*)\)")
CODE_TICK_RE = re.compile(r"`([^`]*)`")
CODE_LIKE_RE = re.compile(r"\.(?:tsx?|go|json|sql|py|css)\b|^[a-z]+[A-Z]\w*$|^\w+\(|_\w+|^[A-Z]\w+[A-Z]\w+$")

SHEET_LABELS = {"chat.md": "Messages", "content.md": "Videos", "dashboard.md": "App screens",
                "exam.md": "Exams", "family.md": "Family app", "identity.md": "Accounts and PINs",
                "lesson.md": "Live lessons", "partners.md": "Vouchers", "public.md": "Website"}

# ------------------------------------------------------------------ normalisation
FOLD = str.maketrans({"ə": "e", "ı": "i", "ö": "o", "ü": "u", "ş": "s", "ç": "c", "ğ": "g"})
WORD_RE = re.compile(r"[^\W_]+", re.U)
STOPWORDS = set("""
the a an and or of to in on for is are be it this that with as by at from not no can if then when what how
who which do does was were has have will its their there than but all any each only into out up so also
və ya ilə bu o bir də da ki üçün nə necə niyə mən sən biz siz onlar var yox mi mı mu mü edə edir olar olur
olmaq etmək harada hara nədir deyil çox daha bəs belə amma ancaq salam zəhmət xahiş edirəm
simart tətbiq tətbiqdə tətbiqində tətbiqi app
""".split())
STEM_LEN = 5
# Word starts (folded, STEM_LEN letters) of everyday Azerbaijani verbs and fillers: they also occur in the
# sheets' quoted UI texts and pulled in unrelated sections ("bilərəm", "istəyirəm", "sonra", "yaşlı", ...).
STOP_STEMS = {"biler", "bilme", "bilmi", "istey", "istes", "isted", "istem", "sonra", "eger", "yasli", "yasin",
              "edim", "etmel", "neyin", "hansi", "tapma", "almaq", "verer", "olsa", "olsun", "lazim", "edek",
              "edeb", "olub", "gorun", "zehme", "salam", "tesek"}
# The question's own words that count less (they appear in many sections: exam points, quiz time,
# game time, focus mode)
QUERY_WEIGHTS = {"xal": 0.5, "xalla": 0.5, "xalim": 0.5, "vaxt": 0.4, "vaxti": 0.4, "rejim": 0.5}
# The sheets are English with the app's Azerbaijani labels quoted, the questions Azerbaijani: a small
# hand-made word list (folded Azerbaijani word start -> English words) adds the English words to the query.
GLOSSARY = {
    "verdis": "habit", "tapsiriq": "task habit", "seriya": "streak", "ardicil": "streak consecutive bonus",
    "xal": ("points xp", 0.5), "xp": "xp", "bal": ("points score", 0.5),
    "sinif": "class", "sinf": "class", "imtahan": "exam", "sual": "question", "cavab": "answer",
    "dogru": "correct", "duzgun": "correct", "netice": "result results", "qiymet": "grade grading",
    "tehvil": "hand in", "vaxt": ("time", 0.5), "muddet": "time limit deadline", "limit": "limit",
    "mehdudiyyet": "limit rules", "basla": "start", "geri": "undo back", "sil": "delete remove edit",
    "deyis": "change edit", "elave": "add", "yarat": "create", "azal": "lower decrease spend refund",
    "yetmir": "not enough", "kifayet": "not enough",
    "sifre": "password", "unut": "forgot password reset", "pin": "pin", "giris": "login", "daxil": "login enter",
    "qeydiyyat": "signup", "hesab": "account", "profil": "profile", "avatar": "avatar", "ad": "name",
    "rejim": "mode", "kec": "switch", "usaq": "child", "valideyn": "parent", "aile": "family",
    "muellim": "teacher", "sagird": "student", "dost": "friend children other", "yoldas": "friend classmate",
    "mesaj": "message chat", "yaz": ("write message", 0.5), "gor": ("see shown", 0.5), "danis": "chat message talk",
    "mubadile": "chat message", "qrup": "group", "oxu": "read", "ders": "lesson",
    "lovhe": "whiteboard board", "lider": "leaderboard ranking",
    "mikrofon": "mic microphone", "sekil": "picture photo", "fayl": "files", "el qaldir": "raise hand",
    "video": "video", "animasiya": "video", "izle": "watch", "qeyd": "note notes", "fokus": "focus lock",
    "kilid": "lock", "ekran": "screen", "oyun": "game games", "seviyye": "level", "liqa": "league tier",
    "mukafat": "reward", "hediyye": "reward gift", "cuzdan": "wallet balance", "pul": "money allowance",
    "iane": "donation donate", "kod": "code", "kupon": "voucher", "teref": "partner", "istifade": "using use", "partnyor": "partner",
    "sosial": "social feed", "paylas": "post share", "serh": "comment", "beyen": "like", "tema": "theme",
    "bildiris": "notification", "analitika": "dashboard analitika radar", "bacariq": "skill skills radar",
    "hesabla": "scoring score calculated", "bitme": ("deadline ends", 0.7), "bitir": ("deadline ends", 0.7), "statistika": "stats", "tenzimleme": "settings",
    "viktorina": "quiz", "tam ekran": "full screen", "cix": "leave exit logout", "qosul": "join",
    "telefon": "phone", "internet": "connection offline",
}
# Phrases read before single words; their words are then not read again ("lider lövhəsi" is the leaderboard,
# not the lesson whiteboard).
GLOSSARY_PHRASES = {
    "lider lovhe": "leaderboard ranking", "birden cox": "multiple", "bir nece": "multiple",
    "aciq sual": "open question", "nece sual": "question types", "dogru cavab": "correct answers results release",
    "valideyn rejim": "parent mode switch", "usaq rejim": "child mode switch", "fikir mubadile": "chat message", "ekran vaxt": "screen time", "neticeleri elan": "release results",
    "vaxta qeder": "deadline due time limit", "son tarix": "deadline due date", "son muddet": "deadline due date",
    "duzgun islemir": "not working", "bacariq xerite": "skill radar dashboard analitika",
}
# Words that start alike but mean different things: the glossary key doesn't apply to a word that starts
# with the exception ("hesab" = account, "hesabla..." = calculate).
GLOSSARY_NOT = {"hesab": "hesabla"}
# Word starts kept whole instead of cut to STEM_LEN, in the sheets and the questions alike, so "hesablanır"
# (calculated) doesn't match "hesab" (account).
LONG_STEMS = ("hesabla",)
# Words that together mean more than each alone, anywhere in the question: (word starts, each "a|b" = one of,
# English words, weight, glossary keys not to add then).
GLOSSARY_COMBOS = [
    (("imtahan|xal|test|sual", "hesabla"), "Scoring points partial credit", 1.0, ()),
    (("imtahan", "profil"), "İmtahan paneli entry Kim imtahan verir taps their profile", 1.0, ()),
    (("valideyn", "panel"), "analitika parent dashboard radar", 1.0, ()),
    (("ders", "qeyd|izle|yadda|saxla"), "lesson recording board pictures history Yüklə", 1.0, ("qeyd",)),
    (("imtahan", "novbeti|necenci|ne vaxt|hansi gun|gelecek"), "upcoming start time Gələcək", 1.0, ()),
    (("ders", "novbeti|necenci|ne vaxt|hansi gun|gelecek|cedvel"), "no scheduled lessons starts immediately", 1.5, ()),
]
# A weight below 1 counts the added English words less than the child's own words: "xal" and "vaxt"
# appear in many sections (exam points, quiz time, game time) and used to pull in the wrong ones.


def normalize(text, fold=True):
    t = unicodedata.normalize("NFC", text).replace("İ", "i").replace("I", "i").lower()
    t = t.replace("i̇", "i")
    if fold:
        t = t.translate(FOLD)
    return t


def expand(text):
    """(English words, weight) for the Azerbaijani words of a question (see GLOSSARY, GLOSSARY_PHRASES and
    GLOSSARY_COMBOS)."""
    words = WORD_RE.findall(normalize(text, True))
    joined = " " + " ".join(words) + " "
    extra, skip = [], set()
    for starts, en, weight, suppress in GLOSSARY_COMBOS:
        if all(any(w.startswith(p) for w in words for p in alt.split("|")) for alt in starts):
            extra.append((en, weight))
            skip.update(suppress)
    for key, en in GLOSSARY_PHRASES.items():
        if " " + key in joined:
            extra.append((en, 1.0))
            joined = re.sub(" " + re.escape(key) + r"\w*", " ", joined)
    words = joined.split()
    for key, en in GLOSSARY.items():
        if key in skip:
            continue
        but = GLOSSARY_NOT.get(key, ())
        if (" " in key and " " + key in joined) or any(w.startswith(key) and not w.startswith(but) for w in words):
            extra.append(en if isinstance(en, tuple) else (en, 1.0))
    return extra


def tokens(text, fold=True, stem=True):
    out = []
    for w in WORD_RE.findall(normalize(text, fold)):
        if w in STOPWORDS or (fold and w in _FOLDED_STOP):
            continue
        if len(w) < 2 and not w.isdigit():
            continue
        t = w[:STEM_LEN] if stem and not w.isdigit() else w
        if stem:
            t = next((ls for ls in LONG_STEMS if w.startswith(ls)), t)
        if fold and stem and t in STOP_STEMS:
            continue
        out.append(t)
    return out


_FOLDED_STOP = {normalize(w) for w in STOPWORDS}


# ------------------------------------------------------------------ sections
class Section:
    __slots__ = ("sid", "file", "level", "heading", "path", "text", "parent", "excluded", "why", "part")

    def __init__(self, sid, file, level, heading, path, parent):
        self.sid, self.file, self.level, self.heading, self.path, self.parent = sid, file, level, heading, path, parent
        self.text, self.excluded, self.why, self.part = "", False, None, None

    @property
    def title(self):
        if self.part:
            return self.part[2]
        parts = [SHEET_LABELS.get(self.file, self.file)] + [clean_heading(h) for h in self.path[1:]]
        return " › ".join(parts)

    def to_dict(self):
        return {"sid": self.sid, "title": self.title, "chars": len(self.text)}


def clean_heading(h):
    h = re.sub(r"^#+\s*", "", h)
    h = _strip_code(h)
    return re.sub(r"\s+", " ", h).strip(" :;-")


def _strip_code(text):
    text = CODE_PAREN_RE.sub("", text)
    text = CODE_TICK_RE.sub(lambda m: "" if CODE_LIKE_RE.search(m.group(1)) else m.group(1), text)
    text = API_RE.sub("the server", text)
    return _tidy(EMPTY_PAREN_RE.sub("", text))


_FILLER = {"is", "in", "see", "from", "via", "by", "and", "or", "set", "e.g", "rule", "phase"}


def _tidy(text):
    """Leftovers of removed code references: "( is set)", "(, ; )", "Rule: .", lines of bare punctuation."""
    def paren(m):
        inner = m.group(1)
        words = [w for w in re.findall(r"[\w.]+", inner) if w.lower().strip(".") not in _FILLER]
        if not words:
            return ""
        return "(" + re.sub(r"^[\s,;:]+|[\s,;:]+$", "", inner) + ")"
    text = re.sub(r"\(([^()]*)\)", paren, text)
    text = re.sub(r"\bRules?:\s*(?=[.;]|$)[.;]?", "", text, flags=re.M)
    text = re.sub(r"^[\s,.;:]+$", "", text, flags=re.M)
    return re.sub(r"[ \t]+([.,;:])", r"\1", text)


def clean_body(lines):
    """Drops internal items (a line with its indented continuation lines) and code references."""
    blocks = []
    for ln in lines:
        if blocks and ln[:1] in (" ", "\t") and ln.strip():
            blocks[-1].append(ln)
        else:
            blocks.append([ln])
    keep = ["\n".join(b) for b in blocks if not EXCLUDE_LINE_RE.search("\n".join(b))]
    text = _strip_code("\n".join(keep))
    text = "\n".join(ln.rstrip() for ln in text.splitlines())
    text = re.sub(r"^-{3,}$", "", text, flags=re.M)
    text = re.sub(r"[ \t]+([.,;:])", r"\1", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _part(fname, heading, under_excluded):
    """The INCLUDE_PARTS entry for a heading: under an excluded section (repo sheets), or written under the
    part's own title (bundle copy)."""
    h = clean_heading(heading).lower()
    for part in INCLUDE_PARTS:
        if part[0] != fname:
            continue
        if h == clean_heading(part[2]).lower() or (under_excluded and re.search(part[1], "### " + h)):
            return part
    return None


def part_body(part, lines):
    """Only the part's chosen items, code references removed."""
    items, keep = [], False
    for ln in lines:
        if ln.startswith("- "):
            keep = bool(re.search(part[3], ln, re.I))
        elif not ln.strip() or ln[:1] not in (" ", "\t"):
            keep = False
        if keep:
            items.append(ln)
    text = "\n".join(items)
    for rx, new in part[4]:
        text = re.sub(rx, new, text)
    return clean_body(text.splitlines())


def _excluded(fname, heading):
    h = heading.lower()
    for f, rx, why in EXCLUDE_SECTIONS:
        if f in ("*", fname) and re.search(rx, h):
            return why
    return None


def load_sections(knowledge_dir=KNOWLEDGE_DIR):
    """All sections of all sheets (excluded ones too, flagged), in file order."""
    sections = []
    for p in sorted(pathlib.Path(knowledge_dir).glob("*.md")):
        stack, body, cur = [], [], None
        in_fence = False

        def close():
            if cur is not None:
                cur.text = "" if cur.excluded else part_body(cur.part, body) if cur.part else clean_body(body)
        for ln in p.read_text(encoding="utf-8").splitlines():
            if ln.startswith("```"):
                in_fence = not in_fence
            m = None if in_fence else re.match(r"^(#{1,4})\s+\S", ln)
            if not m:
                body.append(ln)
                continue
            close()
            body = []
            level = len(m.group(1))
            while stack and stack[-1].level >= level:
                stack.pop()
            parent = stack[-1] if stack else None
            path = (parent.path if parent else []) + [ln.strip()]
            cur = Section(f"{p.name}#{len(sections)}", p.name, level, ln.strip(), path, parent)
            why = _excluded(p.name, ln.strip())
            if why or (parent and parent.excluded and parent.level > 1):   # a sheet's # intro doesn't cascade
                cur.excluded, cur.why = True, why or parent.why
            part = _part(p.name, ln.strip(), cur.excluded) if level > 2 else None
            if part:
                cur.excluded, cur.why, cur.part = False, None, part
            sections.append(cur)
            stack.append(cur)
        close()
    return sections


def export_sheets(sections=None):
    """{file name: markdown} with only what the index uses: excluded sections and code references removed.
    This is what goes into the Kaggle bundle (llm/knowledge/*.md there); indexing it gives the same sections."""
    sections = sections if sections is not None else load_sections()
    out = {}
    for s in sections:
        if s.excluded and s.level > 1:
            continue
        parts = out.setdefault(s.file, [])
        head = "#" * s.level + " " + clean_heading(s.part[2] if s.part else s.heading)
        if s.level == 1:
            parts.append(head + "\n\n" + EXPORT_NOTE)
        else:
            parts.append(head + ("\n\n" + s.text if s.text else ""))
    return {f: "\n\n".join(p) + "\n" for f, p in out.items()}


EXPORT_NOTE = ("Bundle copy, made by llm/finetune/simart_ft/retrieve.py: internal, staff-only and sample-answer "
               "sections and code references are left out. The full sheet is in the repo.")


def kept_sections(sections=None):
    sections = sections if sections is not None else load_sections()
    return [s for s in sections if not s.excluded and len(s.text) >= 40]


# ------------------------------------------------------------------ BM25
class Index:
    def __init__(self, sections=None, fold=True, stem=True, k1=1.2, b=0.5, title_weight=2, glossary=True):
        self.glossary = glossary
        self.sections = kept_sections(sections)
        self.fold, self.stem, self.k1, self.b = fold, stem, k1, b
        self.docs = []
        for s in self.sections:
            title_toks = tokens(s.title, fold, stem)
            self.docs.append(Counter(title_toks * title_weight + tokens(s.text, fold, stem)))
        self.lens = [sum(d.values()) for d in self.docs]
        self.avg = sum(self.lens) / max(1, len(self.lens))
        df = Counter(w for d in self.docs for w in d)
        n = len(self.docs)
        self.idf = {w: math.log(1 + (n - c + 0.5) / (c + 0.5)) for w, c in df.items()}

    def query_weights(self, query):
        """word -> weight: the question's own words count 1, 1.5, 2, ... for 1, 2, 3 uses; GLOSSARY words
        add their weight."""
        q = Counter(tokens(query, self.fold, self.stem))
        w = {t: (1 + 0.5 * (c - 1)) * QUERY_WEIGHTS.get(t, 1) for t, c in q.items()}
        if self.glossary:
            for en, weight in expand(query):
                for t in set(tokens(en, self.fold, self.stem)):
                    w[t] = w.get(t, 0) + weight * (0.5 if t in q else 1)
        return w

    def scores(self, query):
        q = self.query_weights(query)
        res = []
        for i, d in enumerate(self.docs):
            s = 0.0
            norm = self.k1 * (1 - self.b + self.b * self.lens[i] / self.avg)
            for w, qw in q.items():
                f = d.get(w)
                if f:
                    s += self.idf[w] * f * (self.k1 + 1) / (f + norm) * qw
            res.append(s)
        return res

    def ranked(self, query):
        sc = self.scores(query)
        order = sorted(range(len(sc)), key=lambda i: (-sc[i], i))
        return [(self.sections[i], sc[i]) for i in order if sc[i] > 0]

    def top(self, query, k=3, budget_chars=4500):
        """Up to k sections in rank order whose texts fit the budget (the first one is cut if it alone is too long)."""
        picked, used = [], 0
        for s, sc in self.ranked(query):
            if len(picked) >= k:
                break
            size = len(s.title) + len(s.text) + 8
            if picked and used + size > budget_chars:
                continue
            picked.append(s)
            used += size
        return picked


# "Is there / can I / is it possible" questions get a reserved extra slot for the best-matching
# "What the app does NOT do" section, so a missing feature is answered from the list instead of invented.
EXISTENCE_RE = re.compile(r"\bvar\s*m[iı]|\bvarm[iı]|mumkun|\bbiler(?:em|ik|sen|siniz)?\s*m[iı]\b|"
                          r"\bbiler(?:em|ik|sen|siniz)?\s*\?|\bolar\s*m[iı]|\bolar\s*\?|\bbilmir|"
                          r"mehdudiyyet|\byoxdur", re.I)
# "Necə / harada ... edə bilərəm?" asks how, not whether: no slot for that sentence
HOW_RE = re.compile(r"\b(nece|harada|haradan|hara|ne|hansi|neyle)\b", re.I)
STRONG_EXISTENCE_RE = re.compile(r"varm|var\s*m[iı]|mumkun|bilmir|yoxdur|mehdudiyyet")
NOT_DO_RE = re.compile(r"does not do", re.I)
NOT_DO_EXTRA_CHARS = 1300   # the slot's own room, on top of the budget (the longest such section is ~1,240)


def asks_existence(query):
    """True if a sentence of the question asks whether something exists or is possible ("varmı",
    "mümkündürmü", "... edə bilərəm?", "olar?", "bilmir", "məhdudiyyət") and isn't a how/where question."""
    for sent in re.split(r"(?<=[.?!])\s+|\n", normalize(query, True)):
        if EXISTENCE_RE.search(sent) and not (HOW_RE.search(sent) and not STRONG_EXISTENCE_RE.search(sent)):
            return True
    return False


NOT_DO_AREA_BONUS = 4.0   # if a picked section is from the same area (sheet, or family.md part) as the list


def _area(s):
    """A "does NOT do" list covers its parent part: the whole sheet for a ## list, the ## part for a ### list.
    A re-included part (INCLUDE_PARTS) has its own area from its fixed title: its parent section is excluded, so
    the bundle copy files it under another heading, and the area must be the same in the repo and the bundle."""
    if s.part:
        return ("part",) + tuple(s.part[2].split(" › ")[:-1])
    return tuple(s.path[:-1]) if s.level > 2 else tuple(s.path[:1])


def pick(index, query, k=3, budget_chars=4500, not_do=True):
    """The sections given to the model: index.top(...), plus for an existence question the best
    "does NOT do" section (if none is there yet): its own score, plus a bonus if a picked section is from
    the same area, so a photo question in a chat context gets the chat list, not the social one."""
    picked = index.top(query, k, budget_chars)
    if not_do and asks_existence(query) and not any(NOT_DO_RE.search(s.title) for s in picked):
        best, best_sc = None, 0.0
        for s, sc in index.ranked(query):
            if not NOT_DO_RE.search(s.title) or len(s.title) + len(s.text) + 8 > NOT_DO_EXTRA_CHARS:
                continue
            area = _area(s)
            sc += NOT_DO_AREA_BONUS * any(tuple(x.path[:len(area)]) == area for x in picked)
            if sc > best_sc:
                best, best_sc = s, sc
        if best is not None:
            picked.append(best)
    return picked


def facts_for(index, context, audience, k=3, budget_chars=4500):
    """(sections, the conversation with the facts block): one call for the training records (app_help_v2),
    the test questions and the live assistant, so all three get the same facts for the same questions.
    Only the user turns are read, so a whole training conversation and its test prefix match."""
    secs = pick(index, query_text(context), k, budget_chars)
    return secs, with_facts(context, secs, budget_chars, audience)


def query_text(context):
    """The child's or parent's questions so far; the last one counts twice."""
    users = [m["content"] for m in context if m["role"] == "user"]
    return " ".join(users + users[-1:]) if users else ""


# ------------------------------------------------------------------ prompt text (Azerbaijani, minimal)
FACTS_HEADER = "SİMART haqqında faktlar (tətbiqin qeydlərindən):"
FACTS_OPEN, FACTS_CLOSE = "<faktlar>", "</faktlar>"
# One rule line per audience, said to the model (it is told how to talk to the child or the parent).
_RULE_HEAD = "Yalnız bu faktlara əsasən cavab ver. Faktlarda olmayan düymə, səhifə və ya bölmə adı çəkmə. "
_RULE_TAIL = " Faktlar ingiliscədir, cavabı Azərbaycan dilində yaz."
FACTS_RULES = {
    "child": _RULE_HEAD + "Faktlarda cavab yoxdursa, bilmədiyini açıq de və uşağa bunu valideyninə deməyi "
                          "məsləhət gör." + _RULE_TAIL,
    "parent": _RULE_HEAD + "Faktlarda cavab yoxdursa, bilmədiyini açıq de və valideynə «Əlaqə» səhifəsindən "
                           "SİMART komandasına yazmağı təklif et." + _RULE_TAIL,
}


def rule_for(audience):
    """"parent" -> the parent line; child_6_8 / child_9_11 / child_12_14 -> the child line."""
    return FACTS_RULES["parent" if audience == "parent" else "child"]


def facts_block(sections, budget_chars=4500, audience="parent"):
    parts = []
    for s in sections:
        parts.append(f"## {s.title}\n{s.text}")
    body = "\n\n".join(parts)
    if any(NOT_DO_RE.search(s.title) for s in sections):
        budget_chars += NOT_DO_EXTRA_CHARS
    if len(body) > budget_chars:
        body = body[:budget_chars].rsplit("\n", 1)[0] + "\n…"
    return f"{FACTS_HEADER}\n{FACTS_OPEN}\n{body}\n{FACTS_CLOSE}\n{rule_for(audience)}"


def with_facts(context, sections, budget_chars=4500, audience="parent"):
    """A copy of the conversation with the facts block added after the existing system prompt."""
    msgs = [dict(m) for m in context]
    block = facts_block(sections, budget_chars, audience)
    if msgs and msgs[0]["role"] == "system":
        msgs[0]["content"] = msgs[0]["content"].rstrip() + "\n\n" + block
    else:
        msgs.insert(0, {"role": "system", "content": block})
    return msgs


# ------------------------------------------------------------------ gold sections from a record's "facts"
def _key(h, fold=True):
    return " ".join(WORD_RE.findall(normalize(clean_heading(h), fold)))


def gold_sections(selectors, sections):
    """Section ids (with their descendants) named by a record's facts selectors.
    Returns (gold_groups, unmatched, excluded): one set of ids per selector that maps to kept text."""
    by_file = {}
    for s in sections:
        by_file.setdefault(s.file, []).append(s)
    groups, unmatched, excluded = [], [], []
    for sel in selectors:
        m = re.match(r"llm/knowledge/([\w.]+\.md)\s*§\s*(.+)$", sel.strip())
        if not m:
            unmatched.append(sel)
            continue
        fname, parts = m.group(1), [p.strip() for p in m.group(2).split(" > ")]
        cands = by_file.get(fname, [])
        hit = None
        for want in [parts[-1]]:
            wk = _key(want)
            exact = [s for s in cands if _key(s.heading) == wk]
            if len(parts) > 1:
                pk = _key(parts[0])
                exact = [s for s in exact if any(_key(a) == pk or _jacc(_key(a), pk) >= 0.6 for a in s.path[:-1])]
            if not exact:
                best = max(cands, key=lambda s: _jacc(_key(s.heading), wk), default=None)
                if best is not None and _jacc(_key(best.heading), wk) >= 0.5:
                    exact = [best]
            hit = exact[0] if exact else None
        if hit is None:
            unmatched.append(sel)
            continue
        ids = {s.sid for s in cands if hit in _ancestors(s) or s is hit}
        kept = {s.sid for s in cands if s.sid in ids and not s.excluded and len(s.text) >= 40}
        if kept:
            groups.append(kept)
        else:
            excluded.append(sel)
    return groups, unmatched, excluded


def _ancestors(s):
    out, p = [], s.parent
    while p is not None:
        out.append(p)
        p = p.parent
    return out


def _jacc(a, b):
    x, y = set(a.split()), set(b.split())
    return len(x & y) / max(1, len(x | y))


# ------------------------------------------------------------------ recall measurement
def ascii_typed(text):
    """The question as typed on a keyboard without Azerbaijani letters (ə->e, ş->s, ...)."""
    return normalize(text, True)


def recall(records, index, ks=(1, 3, 5), budget_chars=None, typed=None):
    """hit@k: share of questions with at least one named section in the top k.
    cover@k: share of a question's named sections (selectors) found in the top k, averaged."""
    from simart_ft.chat import eval_items
    secs = load_sections()
    hits = {k: 0 for k in ks}
    cover = {k: 0.0 for k in ks}
    n, misses, unmatched, excl = 0, [], Counter(), Counter()
    for it, rec in zip(eval_items(records), records):
        groups, um, ex = gold_sections(rec.get("facts") or [], secs)
        unmatched.update(um)
        excl.update(ex)
        if not groups:
            continue
        n += 1
        q = query_text(it["context"])
        if typed:
            q = typed(q)
        ranked = [s.sid for s, _ in index.ranked(q)]
        for k in ks:
            top = ([s.sid for s in index.top(q, k, budget_chars)] if budget_chars else ranked[:k])
            got = [g for g in groups if g & set(top)]
            hits[k] += bool(got)
            cover[k] += len(got) / len(groups)
        if not any(g & set(ranked[:max(ks)]) for g in groups):
            misses.append({"id": it["id"], "question": q[:160],
                           "top": [index.sections[[x.sid for x in index.sections].index(s)].title for s in ranked[:3]],
                           "wanted": rec["facts"][:3]})
    return {"questions": n, "hit": {k: round(hits[k] / max(1, n), 3) for k in ks},
            "cover": {k: round(cover[k] / max(1, n), 3) for k in ks},
            "misses": misses, "unmatched_selectors": dict(unmatched), "selectors_on_excluded_text": dict(excl)}


def _cli():
    import argparse
    from simart_ft.split import read_jsonl
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("recall")
    r.add_argument("--split", default=str(LLM_DIR / "data" / "splits" / "app_help_v1"))
    r.add_argument("--budget", type=int, default=4500)
    r.add_argument("--misses", type=int, default=6)
    sub.add_parser("excluded")
    a = sub.add_parser("ask")
    a.add_argument("question")
    a.add_argument("-k", type=int, default=3)
    args = ap.parse_args()
    if args.cmd == "excluded":
        secs = load_sections()
        for s in secs:
            if s.excluded and (s.parent is None or not s.parent.excluded or s.parent.level == 1):
                print(f"{s.file:14} {clean_heading(s.heading)[:70]:70}  {s.why}")
        kept = kept_sections(secs)
        print(f"\nkept {len(kept)} sections, {sum(len(s.text) for s in kept)} chars; "
              f"excluded {sum(s.excluded for s in secs)} sections")
        return
    if args.cmd == "ask":
        ix = Index()
        for s in ix.top(args.question, args.k):
            print(f"- {s.title} ({len(s.text)} chars)")
        return
    out = {}
    for name in ("train", "test"):
        recs = read_jsonl(pathlib.Path(args.split) / f"{name}.jsonl")
        for gl in (False, True):
            for fold in (False, True):
                for stem in (False, True):
                    ix = Index(fold=fold, stem=stem, glossary=gl)
                    res = recall(recs, ix)
                    resb = recall(recs, ix, budget_chars=args.budget)
                    tag = f"{name} words={'on' if gl else 'off'} fold={'on' if fold else 'off'} stem={'on' if stem else 'off'}"
                    print(f"{tag:38} n={res['questions']} hit@1/3/5 {res['hit'][1]:.2f} {res['hit'][3]:.2f} "
                          f"{res['hit'][5]:.2f} | cover@1/3/5 {res['cover'][1]:.2f} {res['cover'][3]:.2f} "
                          f"{res['cover'][5]:.2f} | top-3 within {args.budget} chars: hit {resb['hit'][3]:.2f}")
                    out[tag] = res
        if name == "test":
            for fold in (False, True):
                res = recall(recs, Index(fold=fold), typed=ascii_typed)
                print(f"{'test typed in ASCII, fold=' + ('on' if fold else 'off'):38} n={res['questions']} hit@1/3/5 "
                      f"{res['hit'][1]:.2f} {res['hit'][3]:.2f} {res['hit'][5]:.2f} | cover@3 {res['cover'][3]:.2f}")
    last = out["test words=on fold=on stem=on"]
    print("unmatched selectors:", json.dumps(last["unmatched_selectors"], ensure_ascii=False))
    print("selectors pointing only at excluded text:", json.dumps(last["selectors_on_excluded_text"], ensure_ascii=False))
    for m in last["misses"][: args.misses]:
        print(json.dumps(m, ensure_ascii=False))


if __name__ == "__main__":
    _cli()
