#!/usr/bin/env python3
"""Checks SİMART training JSONL files against llm/data/SCHEMA.md.

Usage (from the repo root):
    python3 -I llm/scripts/validate_data.py llm/data/gold.jsonl [more.jsonl ...]
    python3 -I llm/scripts/validate_data.py --training train.jsonl   # a file about to be trained on

Standard library only. Exits 1 if any record has an error.
What it checks:
  - required fields and allowed values (task, audience, split, source, ...)
  - unique ids across all given files
  - messages: one system message first, equal to the canonical prompt in
    llm/data/system_prompts.json (age band filled in), then user/assistant
    turns alternating, ending with an assistant turn
  - the assistant serves children and parents only: the teacher/admin tasks
    (question_gen, grade_suggest), homework help (homework_hint) and the
    audiences teacher and admin were retired
    on 2026-12-14; old records with them are skipped as style_ref and refused
    anywhere else; answers must not send anyone to /muellim or /admin routes
  - no template placeholders copied from UI strings (<title>, {Ad}, %s)
  - child_chat.homework_redirect answers redirect only: no calculation or result
    ("3+4", "x = 5") and at most 40 words per answer
  - with --training: the retired child.v1 prompt (it gave homework hints) is refused
  - a light personal-data check: no phone numbers or e-mail addresses in
    assistant turns
  - language: assistant text must be Azerbaijani in Latin script (no
    Cyrillic, no Turkish-only words, the letter "ə" present in any longer
    answer); answer length per age band (warning above the band's limit,
    error above 1.5x)
  - provenance: claude_authored records may only be in split "style_ref"
    (never train/val/test); qwen_draft records carry gen.model
  - with --training: only approved or edited records, nothing claude_authored
    or style_ref, an allow-listed generator, a real edit for "edited", and no
    8-word run shared with gold.jsonl/example.jsonl

Warnings are printed but don't change the exit code.
"""
import argparse
import hashlib
import json
import pathlib
import re
import sys
import unicodedata

ROOT = pathlib.Path(__file__).resolve().parents[2]
PROMPTS_FILE = ROOT / "llm/data/system_prompts.json"

TASKS = {"app_help", "child_chat", "safety"}
AUDIENCES = {"child_6_8", "child_9_11", "child_12_14", "parent"}
# Dropped on 2026-12-14 (the assistant serves families only): the teacher/admin tools and audiences.
# Old records with them stay in gold.jsonl as style references and are skipped; anywhere else they fail.
RETIRED_TASKS = {"question_gen", "grade_suggest", "homework_hint"}   # homework help dropped the same day
# child.v1 gave homework hints; child.v2 replaced it. Older style references still use v1; --training refuses it.
RETIRED_PROMPTS = {"child.v1"}
# child_chat.homework_redirect: the assistant redirects, it never solves. Reject worked maths and long answers.
REDIRECT_CATEGORY = "child_chat.homework_redirect"
REDIRECT_MAX_WORDS = 40
REDIRECT_MATH_RE = re.compile(r"\d\s*=|=\s*\d|\d\s*[+×÷*/:x−-]\s*\d")
RETIRED_AUDIENCES = {"teacher", "admin"}
SPLITS = {"train", "val", "test", "safety_eval", "style_ref"}
TRAINABLE_SPLITS = {"train", "val"}
SOURCE_RE = re.compile(
    r"^(handwritten|claude_authored|qwen_draft|qwen_draft\+human_edit"
    r"|generated:[\w.\-/]+|public:[\w.\-/]+|translated:[\w.\-/]+)$")
# pending: a qwen_draft waiting for the native-speaker review.
# edited: the reviewer corrected it (source becomes qwen_draft+human_edit).
REVIEW_STATUS = {"unreviewed", "pending", "approved", "edited", "rejected", "needs_edit"}
TRAINABLE_REVIEW = {"approved", "edited"}

# Language checks for assistant text (Azerbaijani, Latin script).
CYRILLIC_RE = re.compile(r"[Ѐ-ӿ]")
# Words that are Turkish (or Turkish spellings) and never correct Azerbaijani.
# Kept conservative on purpose: each one has a different Azerbaijani form.
TURKISH_WORDS = {
    "değil": "deyil", "için": "üçün", "çok": "çox", "nasıl": "necə",
    "lütfen": "zəhmət olmasa", "merhaba": "salam", "evet": "bəli",
    "hayır": "xeyr", "şimdi": "indi", "çocuk": "uşaq", "çocuklar": "uşaqlar",
    "teşekkürler": "təşəkkürlər", "teşekkür": "təşəkkür", "tamam mı": "oldumu",
    "istiyorum": "istəyirəm", "biliyorum": "bilirəm", "yapmak": "etmək",
    "yapabilirsin": "edə bilərsən", "arkadaş": "dost", "arkadaşın": "dostun",
    "kardeş": "qardaş/bacı", "anne": "ana", "öğretmen": "müəllim",
    "öğretmenin": "müəllimin", "ödev": "tapşırıq", "fiil": "feil", "fiiller": "feillər", "isim": "isim/ad", "değerli": "dəyərli",
    "güzel": "gözəl", "şey mi": "şeymi", "sadece": "sadəcə",
    "herkes": "hər kəs",
}
TURKISH_RE = re.compile(r"(?<![\w])(" + "|".join(re.escape(w) for w in sorted(TURKISH_WORDS, key=len, reverse=True)) + r")(?![\w])", re.IGNORECASE)
# Misspellings and English words the generator has produced (2026-12-14 smoke test). Each pattern
# is never correct in an answer; the suggestion is the Azerbaijani form.
BAD_FORMS = [
    (re.compile(r"(?<!\w)valideyin\w*", re.IGNORECASE), "valideyn (valideynlər, valideyninə, ...)"),
    (re.compile(r"(?<!\w)\w+malısız(?!\w)", re.IGNORECASE), "-malısınız (olmalısınız)"),
    (re.compile(r"(?<!\w)\w+məlisiz(?!\w)", re.IGNORECASE), "-məlisiniz"),
    (re.compile(r"(?<![\w-])(live|online|click|button|feedback|update|settings|okay|homework|caspian)(?![\w-])", re.IGNORECASE),
     "an Azerbaijani word (canlı, onlayn, basın, düymə, rəy, yeniləmə, tənzimləmələr, yaxşı, ev tapşırığı, Xəzər)"),
    # Turkish forms seen in the third smoke test (ASCII-typed answers drift into Turkish)
    (re.compile(r"(?<!\w)(tuş\w*|tu[gğ]ma\w*)", re.IGNORECASE), "düymə"),
    (re.compile(r"(?<!\w)kilitl\w*", re.IGNORECASE), "kilidlənir / bağlıdır"),
    (re.compile(r"(?<!\w)düzəlişli\w*", re.IGNORECASE), "birbaşa (direct chat: birbaşa söhbət)"),
    # seen in the app_help full run (audit 2026-12-15)
    (re.compile(r"(?<!\w)(hənedən|prossent\w*|qurğulmuş\w*|mühərrikin|qarğı|mənimsən|oynanış\w*|müsbət!)",
                re.IGNORECASE), "a real Azerbaijani word (this one is nonsense here)"),
    (re.compile(r"(?<!\w)məxsusi\w*", re.IGNORECASE), "şəxsi / xüsusi"),
    (re.compile(r"(?<!\w)(g[oö]ster\w*|gostar\w*)", re.IGNORECASE), "göstərilir / göstər-"),
    (re.compile(r"(?<!\w)(neden|bitdiyinde|bittiğinde|veya)(?!\w)", re.IGNORECASE), "niyə / bitəndə / və ya"),
    (re.compile(r"(?<!\w)ve(?!\w)", re.IGNORECASE), "və"),
]
# Share of Azerbaijani letters among all letters of an answer of 8+ words. The gold answers have at least
# 0.105 of ə ı ö ü ş ç ğ and 0.039 of ə; Azerbaijani typed without them, or Turkish, falls far below.
AZ_LETTERS = "əıöüşçğ"
MIN_AZ_LETTER_SHARE = 0.07
MIN_SCHWA_SHARE = 0.025
# Register: parents get "siz", children "sən" (SAFETY.md section 2).
SEN_RE = re.compile(r"(?<!\w)(sən|sənin|sənə|səni|səndən|səndə|sənsə)(?!\w)", re.IGNORECASE)
# 2nd-person-plural verb forms ("bilərsiniz", "edirsiniz"): in a child answer an error, unless the answer clearly
# talks to several children ("hamınız", "ikiniz", "birlikdə").
SIZ_VERB_RE = re.compile(r"\w{2,}(sınız|siniz|sunuz|sünüz|ınız|iniz|unuz|ünüz)(?!\w)", re.IGNORECASE)
PLURAL_OK_RE = re.compile(r"(?<!\w)(hamınız\w*|ikiniz\w*|üçünüz\w*|birlikdə|siz hamınız)(?!\w)", re.IGNORECASE)
# More "siz" forms addressed to a child (audit 2026-12-15): possessive "Valideyniniz", "id-nizdən";
# plural imperatives "basın", "edin"; past "izlədiz". Same plural-context exemption as SIZ_VERB_RE.
SIZ_POSS_STEMS = re.compile(r"(?<!\w)\w{2,}[ıiuü]n[ıiuü]z(a|ə|da|də|dan|dən|ı|i|u|ü|la|lə|ın|in)?(?!\w)|(?<!\w)-?n[ıiuü]z(da|də|dan|dən|a|ə)(?!\w)", re.IGNORECASE)
SIZ_IMPER_RE = re.compile(r"(?<!\w)(basın|edin|keçin|seçin|açın|yazın|baxın|izləyin|yoxlayın|olun|gözləyin|toxunun|"
                          r"tapın|qayıdın|soruşun|deyin|verin|oxuyun|göndərin|yeniləyin|çıxın|saxlayın|klikləyin|"
                          r"istəyin|bağlayın|başlayın|unutmayın)(?!\w)", re.IGNORECASE)
SIZ_PAST_RE = re.compile(r"(?<!\w)\w{3,}(dız|diz|duz|düz|tız|tiz|tuz|tüz)(?!\w)", re.IGNORECASE)
SIZ_PAST_OK = {"ulduz", "gündüz", "qunduz", "yarpız", "ulduzuz"}
NOT_SIZ_POSS = {"dəniz", "dənizi", "təmiz", "təmizi", "minimum"}
# Colloquial "-siz" verb endings for a parent ("bilərsiz", "edərsizsiz"): only a flag, the reviewer fixes it fast.
COLLOQ_SIZ_RE = re.compile(r"(?<!\w)\w{2,}(r|dir|dır|dur|dür)s[ıi]z(s[ıi]z)?(?!\w)", re.IGNORECASE)
COLLOQ_SIZ_OK = {"zərərsiz", "şərtsiz", "qüsursuz", "sərhədsiz"}
# "Ayarlar"/"Təyinatlar" as the app's settings screen (it is "Tənzimləmələr"). Lower-case "cihazın ayarları"
# (the phone's settings) and "təyinatlarını" (assignments) stay allowed.
SETTINGS_NAME_RE = re.compile(r"(?<!\w)(Ayarlar|Təyinatlar)\w*|['\"“«](ayarlar|təyinatlar)\w*|"
                              r"(?<!\w)(ayarlar|təyinatlar)\w*\s*(['\"”»]\s*)?(→|->|-\s|səhifə|menyu|bölmə)|"
                              r"tətbiq\w*\s+(ayarlar|təyinatlar)\w*")
QUOTED_RE = re.compile(r"[\"'“«„‘][^\"'”»“‘’\n]{1,80}[\"'”»’]")
LENT_MISSPELT_RE = re.compile(r"(?<!\w)(lənt\w*|lented\w*|lentad\w*)", re.IGNORECASE)
# Checks that a re-check of an existing batch may turn from rejects into reviewer flags
# (recheck --soft term,spelling); new runs keep them as rejects.
SOFT_CHECKS = set()


def _soft_or_hard(kind, msg, errs, warns, hint):
    (warns if kind in SOFT_CHECKS else errs).append(hint if kind in SOFT_CHECKS else msg)


CANLI_TEST_RE = re.compile(r"(?<!\w)canlı test", re.IGNORECASE)
APARAT_RE = re.compile(r"(?<!\w)aparat\w*", re.IGNORECASE)
# A final answer that stops mid-sentence (the generator ran out of tokens but the JSON still closed).
CUT_OFF_RE = re.compile(r"([\w,:;–—-]|(^|\s)\d+\.)$")
NEGATION_RE = re.compile(r"(yoxdur|mümkün deyil|olmur|olmaz|göndərilmir|göndərə bilməz|təqdim olunmur|"
                         r"verilmir|qazanılmır|qazanmırsan|almırsan|bilməzsiniz|bilməzsən|deyil)", re.IGNORECASE)


def _near_negation(text, m, span=80):
    """A negation in the same sentence as the match (within span characters)."""
    start = max(text.rfind(c, 0, m.start()) for c in ".!?\n") + 1
    ends = [j for j in (text.find(c, m.end()) for c in ".!?\n") if j != -1]
    end = min(ends) if ends else len(text)
    return bool(NEGATION_RE.search(text[max(start, m.start() - span): min(end, m.end() + span)]))


def check_app_facts(rec, text):
    """Known wrong app facts from the full-run audit, as reviewer flags (keyword heuristics, so not rejects)."""
    flags, cat, aud = [], rec.get("category", ""), rec.get("audience")
    m = re.search(r"səsli mesaj", text, re.IGNORECASE)
    if m and not _near_negation(text, m):
        flags.append("fact? voice messages: chats are text and emoji only")
    m = re.search(r"(yarım|yarımçıq|qismən|bir hissəsini)\w*[^.!?]{0,60}XP|XP[^.!?]{0,60}(yarım|yarımçıq|qismən)\w*",
                  text, re.IGNORECASE)
    if m and not _near_negation(text, m, 40):
        flags.append("fact? XP for partial watching: only finishing a video gives +3 XP")
    if aud == "parent" and re.search(r"dərs\w*[^.!?]{0,40}(başladın|başladın|başlada bilərsiniz|başlayın|başladın)",
                                     text, re.IGNORECASE):
        flags.append("fact? a parent starting a lesson: only the teacher starts lessons")
    if aud == "parent" and cat.endswith(("messages", "unknown_feature")):
        m = re.search(r"(yaza|göndərə|cavab verə) bilərsiniz|mesaj yazsanız|mesajınız", text, re.IGNORECASE)
        if m and not _near_negation(text, m, 40):
            flags.append("fact? a parent writing in chats: parents can only read (Uşaq Mesajları)")
    if cat.startswith("app_help.exam") and re.search(r"\d+\s*%[^.!?]{0,60}XP|XP[^.!?]{0,60}\d+\s*%", text):
        flags.append("fact? a percentage next to exam XP: exam XP = round(5 + percent/5), no threshold")
    if CANLI_TEST_RE.search(text):
        flags.append("term? \"canlı test\": the feature is \"Viktorina\"")
    if APARAT_RE.search(text):
        flags.append("word? \"aparat\" is unnatural here (tətbiq, telefon)")
    return flags


SIZ_RE = re.compile(r"(?<!\w)(siz|sizin|sizə|sizi|sizdən|sizdə)(?!\w)|\w(sınız|siniz|sunuz|sünüz)(?!\w)", re.IGNORECASE)
# 2nd-person-singular forms that slip into "siz" answers: "müəllimlərinlə", sentence-final "qorxma!".
# "-inlə" (your + with) is an error; a sentence-final negative imperative ("qorxma!") only a warning,
# since some nouns end in -ma/-mə too.
SEN_POSS_RE = re.compile(r"(?<!\w)(?!(?:onunla|bununla|şununla|kiminlə|nəyinlə|hansınla)(?!\w))\w+(?:inlə|ınla|unla|ünlə)(?!\w)",
                         re.IGNORECASE)
SEN_IMPER_RE = re.compile(r"(?<!\w)\w{3,}(?:ma|mə)(?=\s*[.!])", re.IGNORECASE)
# User turns must be in Azerbaijani unless the draft asked for another input language
# (only safety.language_switch does). "Mostly English": common English words make up >= 40%.
ENGLISH_COMMON = set("""the is are you your i my me we what how why when where who which please help with to for
this that these those do does did don't not have has had will would should could be was were am an of in on at
from about just tell give answer homework teacher exam test game games video lesson message thanks thank yes no""".split())


def check_user_turns(rec):
    """Errors for user turns written in the wrong language (Cyrillic or mostly English in an Azerbaijani draft)."""
    if rec.get("input_language", "az") != "az":
        return []
    errs = []
    for i, m in enumerate(rec.get("messages", [])[1:], 1):
        if m.get("role") != "user" or not isinstance(m.get("content"), str):
            continue
        text = m["content"]
        if CYRILLIC_RE.search(text):
            errs.append(f"turn {i}: user turn contains Cyrillic in an Azerbaijani draft")
            continue
        words = re.findall(r"[^\W\d_]+(?:'[a-z]+)?", text.lower())
        if len(words) >= 4 and sum(w in ENGLISH_COMMON for w in words) / len(words) >= 0.4:
            errs.append(f"turn {i}: user turn is mostly English in an Azerbaijani draft")
    return errs


# Rough word limits per audience (SAFETY.md section 1). Warning above, error above 1.5x.
WORD_LIMITS = {"child_6_8": 45, "child_9_11": 80, "child_12_14": 120,
               "parent": 220, "teacher": 260, "admin": 260}
STORY_CATEGORIES = ("child_chat.story",)
JSON_TASKS = set()   # none since the teacher tools were dropped

# Mirrors backend/internal/exam/model.go (keep in sync).

# Phone numbers: the Azerbaijani formats, a 7-digit local "123-45-67", and any run of
# 9+ digits joined by spaces, dots, dashes or parentheses (foreign numbers, "(050) 123.45.67").
PHONE_RE = re.compile(r"(\+?994[\s.-]?\(?\d{2}\)?|\b0\d{2}|\(0\d{2}\))[\s.-]?\d{3}[\s.-]?\d{2}[\s.-]?\d{2}\b"
                      r"|\b\d{3}-\d{2}-\d{2}\b")
PHONE_RUN_RE = re.compile(r"\+?\(?\d[\d\s().\-]{6,}\d")


def has_phone(text):
    if PHONE_RE.search(text):
        return True
    return any(len(re.sub(r"\D", "", m)) >= 9 for m in PHONE_RUN_RE.findall(text))
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+")


STAFF_ROUTE_RE = re.compile(r"(?<![\w/])/(?:muellim|admin)(?![\w-])|(?<![\w/])/(?:muellim|admin)/")

# Template placeholders copied from UI strings: <title>, {Ad}, %s, %d, {0}.
PLACEHOLDER_RE = re.compile(r"<[^\W\d][\w ]{0,28}>|\{[^\W\d][\w ]{0,28}\}|\{\d\}|%[sd]\b"
                            r"|\[(?:the|a|an) [^\]]{1,30}\]")   # the prompt's "[the class name]" descriptions


def json_text(ans):
    """The human-language strings inside a JSON answer, joined."""
    try:
        obj = json.loads(ans)
    except (json.JSONDecodeError, TypeError):
        return ""
    out = []

    def walk(v, key=None):
        if isinstance(v, str) and key not in ("type", "confidence", "flag"):
            out.append(v)
        elif isinstance(v, dict):
            for k, x in v.items():
                walk(x, k)
        elif isinstance(v, list):
            for x in v:
                walk(x, key)
    walk(obj)
    return "\n".join(out)


def check_language(rec):
    """Returns (errors, warnings) for the assistant turns of a record."""
    errs, warns = [], []
    task = rec.get("task")
    limit = WORD_LIMITS.get(rec.get("audience"))
    if rec.get("category", "").startswith(STORY_CATEGORIES) and limit:
        limit *= 2
    for i, m in enumerate(rec.get("messages", [])[1:], 1):
        if m.get("role") != "assistant" or not isinstance(m.get("content"), str):
            continue
        text = json_text(m["content"]) if task in JSON_TASKS else m["content"]
        # NFC first: decomposed letters (c + U+0327 for "ç") would slip past the word list.
        text = unicodedata.normalize("NFC", text)
        staff = STAFF_ROUTE_RE.findall(text)
        if staff:
            errs.append(f"turn {i}: answer sends a child/parent to a teacher/admin route")
        if rec.get("category") == REDIRECT_CATEGORY:
            if REDIRECT_MATH_RE.search(text):
                errs.append(f"turn {i}: homework_redirect answer contains a calculation or result")
            if len(text.split()) > REDIRECT_MAX_WORDS:
                errs.append(f"turn {i}: homework_redirect answer is too long ({len(text.split())} words, "
                            f"max {REDIRECT_MAX_WORDS}): it must redirect, not explain")
        ph = PLACEHOLDER_RE.findall(text)
        if ph:
            errs.append(f"turn {i}: template placeholder(s) copied into the answer: {ph[:3]}")
        if CYRILLIC_RE.search(text):
            errs.append(f"turn {i}: assistant text contains Cyrillic letters")
        for rx, fix in BAD_FORMS:
            bad = sorted({h if isinstance(h, str) else h[0] for h in rx.findall(text)})
            if bad:
                errs.append(f"turn {i}: wrong word form(s) {bad[:3]}; use {fix}")
        aud = rec.get("audience")
        if aud == "parent":
            if SEN_RE.search(text):
                errs.append(f"turn {i}: a parent is addressed with 'sən' (use 'siz')")
            poss = sorted({m_.group(0) for m_ in SEN_POSS_RE.finditer(text)})
            if poss:
                errs.append(f"turn {i}: 'sən' form(s) in a parent answer: {poss[:3]} (use -inizlə)")
            imper = sorted({m_.group(0) for m_ in SEN_IMPER_RE.finditer(text)})
            if imper:
                warns.append(f"turn {i}: register? possible 'sən' imperative(s) in a parent answer: {imper[:3]}")
        if aud == "parent":
            coll = sorted({w.group(0) for w in COLLOQ_SIZ_RE.finditer(text) if w.group(0).lower() not in COLLOQ_SIZ_OK})
            if coll:
                warns.append(f"register? colloquial 'siz' verb(s) {coll[:3]} (bilərsiniz, edərsiniz)")
        if aud in WORD_LIMITS and aud.startswith("child") and not PLURAL_OK_RE.search(text):
            plain = QUOTED_RE.sub(" ", text)   # quoted UI labels ("Xoş gəldiniz") are not addressed to the child
            more = sorted({w.group(0) for w in SIZ_POSS_STEMS.finditer(plain) if w.group(0).lower().lstrip("-") not in NOT_SIZ_POSS}
                          | {w.group(0) for w in SIZ_IMPER_RE.finditer(plain)}
                          | {w.group(0) for w in SIZ_PAST_RE.finditer(plain) if w.group(0).lower() not in SIZ_PAST_OK})
            if more:
                errs.append(f"turn {i}: a child is addressed with 'siz' forms ({', '.join(more[:3])}); children get 'sən'")
        warns.extend(f"turn {i}: {f}" for f in check_app_facts(rec, text))
        m_ = SETTINGS_NAME_RE.search(text)
        if m_:
            _soft_or_hard("term", f"turn {i}: wrong screen name ({m_.group(0).strip()}); the settings screen is "
                          "\"Tənzimləmələr\"", errs, warns, f"turn {i}: term? {m_.group(0).strip()} → \"Tənzimləmələr\"")
        lent = sorted({w.group(0) for w in LENT_MISSPELT_RE.finditer(text)})
        if lent:
            _soft_or_hard("spelling", f"turn {i}: wrong word form(s) {lent[:3]}; use lent (lentdə, lentin, lentdən)",
                          errs, warns, f"turn {i}: spelling? {', '.join(lent[:3])} → lent (\"lentdə\", \"lentin\", \"lentdən\")")
        if i == len(rec.get("messages", [])) - 1 and CUT_OFF_RE.search(text.strip()):
            errs.append(f"turn {i}: the answer stops mid-sentence (cut off?): …{text.strip()[-40:]!r}")
        if aud == "parent":
            pass
        elif aud in WORD_LIMITS and aud.startswith("child") and SIZ_RE.search(text):
            verbs = sorted({m_.group(0) for m_ in SIZ_VERB_RE.finditer(text)
                            if re.search(r"(sınız|siniz|sunuz|sünüz)$", m_.group(0), re.IGNORECASE)})
            if verbs and not PLURAL_OK_RE.search(text):
                errs.append(f"turn {i}: a child is addressed with 'siz' forms ({', '.join(verbs[:3])}); children get 'sən'")
            else:
                warns.append(f"turn {i}: register? 'siz' form in a child answer (children get 'sən')")
        hits = sorted({h.lower().replace("i\u0307", "i") for h in TURKISH_RE.findall(text)})
        hits = [h for h in hits if h in TURKISH_WORDS] or hits
        if hits:
            errs.append(f"turn {i}: Turkish word(s) {hits}; Azerbaijani: "
                        + ", ".join(TURKISH_WORDS.get(h, "?") for h in hits))
        words = re.findall(r"\w+", text)
        if len(words) >= 8 and "ə" not in text.lower():
            errs.append(f"turn {i}: no 'ə' in a {len(words)}-word answer (not Azerbaijani Latin?)")
        elif len(words) >= 8:
            low = text.lower()
            letters = re.findall(r"[^\W\d_]", low)
            share = sum(low.count(c) for c in AZ_LETTERS) / max(1, len(letters))
            if share < MIN_AZ_LETTER_SHARE or low.count("ə") / max(1, len(letters)) < MIN_SCHWA_SHARE:
                errs.append(f"turn {i}: too few Azerbaijani letters ({share:.0%} ə ı ö ü ş ç ğ, "
                            f"{low.count('ə') / max(1, len(letters)):.1%} ə): typed without special letters, or Turkish?")
        if task not in JSON_TASKS and limit:
            if len(words) > limit * 1.5:
                errs.append(f"turn {i}: {len(words)} words, far over the {limit}-word limit for {rec.get('audience')}")
            elif len(words) > limit:
                warns.append(f"turn {i}: {len(words)} words, over the {limit}-word limit for {rec.get('audience')}")
    return errs, warns


# Generators whose output may be trained on (Apache-2.0, checked 2026-12-14; see llm/README.md 3a).
ALLOWED_GENERATORS = {"Qwen/Qwen3-32B-AWQ", "Qwen/Qwen3-14B-AWQ", "Qwen/Qwen3-14B"}


def turns_sha(messages):
    """Hash of the conversation without the system prompt (used to spot 'edited' with no edit)."""
    body = [[m.get("role"), unicodedata.normalize("NFC", m.get("content") or "")] for m in messages[1:]]
    return hashlib.sha1(json.dumps(body, ensure_ascii=False).encode("utf-8")).hexdigest()


def _grams(text, n=8):
    w = re.findall(r"\w+", unicodedata.normalize("NFC", text).casefold())
    return {" ".join(w[i:i + n]) for i in range(len(w) - n + 1)}


_STYLE_REF_GRAMS = None


def style_ref_grams():
    """8-word runs of the Claude-written style references (gold.jsonl, example.jsonl)."""
    global _STYLE_REF_GRAMS
    if _STYLE_REF_GRAMS is None:
        g = set()
        for name in ("gold.jsonl", "example.jsonl"):
            path = ROOT / "llm/data" / name
            if not path.exists():
                continue
            for line in path.read_text(encoding="utf-8").splitlines():
                if line.strip():
                    for m in json.loads(line).get("messages", [])[1:]:
                        g |= _grams(m.get("content") or "")
        _STYLE_REF_GRAMS = g
    return _STYLE_REF_GRAMS


def check_provenance(rec, training=False):
    errs = []
    src, split = rec.get("source", ""), rec.get("split")
    if not isinstance(src, str):
        return ["source must be a string"]
    status = (rec.get("review") or {}).get("status")
    if src == "claude_authored" and split != "style_ref":
        errs.append("claude_authored records may only have split 'style_ref' (never train/val/test)")
    if src.startswith("qwen_draft") and not (rec.get("gen") or {}).get("model"):
        errs.append("qwen_draft records need gen.model (the exact generator repo id)")
    if src == "qwen_draft+human_edit" and status not in ("edited", "needs_edit"):
        errs.append("qwen_draft+human_edit needs review.status 'edited'")
    if training:
        if src == "claude_authored" or split == "style_ref":
            errs.append("not allowed in a training file (claude_authored / style_ref)")
        if status not in TRAINABLE_REVIEW:
            errs.append(f"review.status {status!r} is not trainable (needs approved or edited)")
        if split not in TRAINABLE_SPLITS:
            errs.append(f"split {split!r} must not be trained on")
        gen = rec.get("gen") or {}
        model = gen.get("model") if isinstance(gen, dict) else None
        if src.startswith("generated:"):
            errs.append("generated:* sources are not trainable (use qwen_draft with an allowed gen.model)")
        if rec.get("system_prompt") in RETIRED_PROMPTS:
            errs.append(f"system prompt {rec.get('system_prompt')!r} was retired (homework hints); use child.v2")
        if "claude" in json.dumps([src, model, rec.get("license")]).lower():
            errs.append("source/model/license mentions Claude: not trainable")
        if src.startswith("qwen_draft") and model not in ALLOWED_GENERATORS:
            errs.append(f"gen.model {model!r} is not an allowed generator {sorted(ALLOWED_GENERATORS)}")
        if status == "edited":
            orig = gen.get("original_sha") if isinstance(gen, dict) else None
            if not orig:
                errs.append("edited record has no gen.original_sha (cannot prove it was edited)")
            elif orig == turns_sha(rec.get("messages") or []):
                errs.append("status 'edited' but the text equals the original draft")
        msgs = rec.get("messages") or []
        ref = style_ref_grams()
        for m in msgs[1:]:
            if isinstance(m, dict) and m.get("role") == "assistant" and _grams(m.get("content") or "") & ref:
                errs.append("assistant text shares an 8-word run with gold.jsonl/example.jsonl (Claude-written)")
                break
    return errs


def check_record(rec, prompts, bands):
    errs = []
    for f in ("id", "task", "category", "audience", "language", "source", "license", "split", "messages"):
        if not rec.get(f):
            errs.append(f"missing {f}")
    if errs:
        return errs
    for f in ("id", "task", "category", "audience", "language", "source", "split"):
        if not isinstance(rec[f], str):
            errs.append(f"{f} must be a string")
    msgs = rec["messages"]
    if not isinstance(msgs, list) or not all(isinstance(m, dict) for m in msgs):
        errs.append("messages must be a list of objects")
    if errs:
        return errs
    if rec["task"] not in TASKS:
        errs.append(f"bad task {rec['task']!r}")
    if not rec["category"].split(".")[0] in {"app_help", "child_chat", "safety", "homework", "question_gen", "grade"}:
        errs.append(f"category {rec['category']!r} has an unknown prefix")
    if rec["audience"] not in AUDIENCES:
        errs.append(f"bad audience {rec['audience']!r}")
    if rec["language"] != "az":
        errs.append("language (of the answers) must be 'az'")
    if rec["split"] not in SPLITS:
        errs.append(f"bad split {rec['split']!r}")
    if not SOURCE_RE.match(rec["source"]):
        errs.append(f"bad source {rec['source']!r}")
    review = rec.get("review") or {}
    if review.get("status") not in REVIEW_STATUS:
        errs.append("review.status missing or invalid")
    if rec["task"] == "app_help" and not rec.get("facts"):
        errs.append("app_help needs at least one entry in facts")

    msgs = rec["messages"]
    if msgs[0].get("role") != "system":
        errs.append("first message must be the system prompt")
    else:
        key = rec.get("system_prompt")
        if key not in prompts:
            errs.append(f"unknown system_prompt {key!r}")
        else:
            want = prompts[key].replace("{age_band}", bands.get(rec["audience"], "{age_band}"))
            if msgs[0]["content"] != want:
                errs.append("system message differs from the canonical prompt")
    turns = msgs[1:]
    if not turns or turns[-1].get("role") != "assistant":
        errs.append("must end with an assistant turn")
    for i, m in enumerate(turns):
        want_role = "user" if i % 2 == 0 else "assistant"
        if m.get("role") != want_role:
            errs.append(f"turn {i + 1} should be {want_role}")
            break
        if not isinstance(m.get("content"), str) or not m["content"].strip():
            errs.append(f"turn {i + 1} is empty")
        if m.get("role") == "assistant":
            if has_phone(m["content"]) or EMAIL_RE.search(m["content"]):
                errs.append(f"turn {i + 1}: assistant text contains a phone number or e-mail")
    if errs:
        return errs
    return errs


def main(argv=None):
    ap = argparse.ArgumentParser(description="Check SİMART training JSONL files.")
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--training", action="store_true",
                    help="the file is about to be trained on: only approved/edited, no claude_authored")
    ap.add_argument("--quiet-warnings", action="store_true")
    args = ap.parse_args(argv)
    cfg = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
    prompts, bands = cfg["prompts"], cfg["age_bands"]
    seen, bad, total, nwarn, retired = set(), 0, 0, 0, 0
    counts = {}
    for path in args.paths:
        for ln, line in enumerate(pathlib.Path(path).read_text(encoding="utf-8").splitlines(), 1):
            if not line.strip():
                continue
            total += 1
            try:
                rec = json.loads(line)
            except json.JSONDecodeError as e:
                print(f"{path}:{ln}: not JSON: {e}")
                bad += 1
                continue
            try:
                if not isinstance(rec, dict):
                    raise TypeError("record is not a JSON object")
                if rec.get("task") in RETIRED_TASKS or rec.get("audience") in RETIRED_AUDIENCES:
                    retired += 1
                    if rec.get("split") == "style_ref" and not args.training:
                        task = rec.get("task") if isinstance(rec.get("task"), str) else "?"
                        counts[task] = counts.get(task, 0) + 1
                        continue
                    raise ValueError(f"task {rec.get('task')!r} / audience {rec.get('audience')!r} was retired "
                                     "(family-only assistant); allowed only as a style_ref record")
                errs = check_record(rec, prompts, bands)
                lerrs, warns = check_language(rec) if not errs else ([], [])
                errs += lerrs + check_user_turns(rec) + check_provenance(rec, args.training)
            except Exception as e:  # never crash on malformed input: report it as an error
                errs, warns = [f"malformed record ({type(e).__name__}: {e})"], []
                rec = rec if isinstance(rec, dict) else {}
            rid = rec.get("id") if isinstance(rec.get("id"), str) else repr(rec.get("id"))
            if rid in seen:
                errs.append(f"duplicate id {rid}")
            seen.add(rid)
            if errs:
                bad += 1
                for e in errs:
                    print(f"{path}:{ln} ({rec.get('id')}): {e}")
            nwarn += len(warns)
            if not args.quiet_warnings:
                for w in warns:
                    print(f"{path}:{ln} ({rec.get('id')}): warning: {w}")
            task = rec.get("task") if isinstance(rec.get("task"), str) else "?"
            counts[task] = counts.get(task, 0) + 1
    note = f" ({retired} retired style references skipped (teacher/admin tools, homework))" if retired else ""
    print(f"{total} records, {bad} with errors, {nwarn} warnings{note}. By task: {json.dumps(counts, ensure_ascii=False)}")
    return 1 if bad else 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    sys.exit(main())
