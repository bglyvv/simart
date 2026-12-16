# Fact audit brief (area D: features the app doesn't have, and questions the sheets can't answer)

You judge SİMART help-assistant answers (Azerbaijani) against the app's fact sheets. Read-only: change no files
except the output file. Never write new answers or example conversations.

**Source of truth:** `family.md`, `dashboard.md`, `identity.md`, `exam.md`, `content.md`, `chat.md`, `lesson.md`, `partners.md`, `public.md` in `llm/knowledge/` (the repo copies, full text). The `reference_answer_reviewed`
is a human-reviewed answer: use it as a guide only; if it contradicts the sheets, the sheets win (note it in
`ref_issue`).

**Input:** `input_D.jsonl`, one JSON object per line: `key`, `id`, `category`, `audience`,
`conversation_before_answer` (the user's turns and earlier answers), `reference_answer_reviewed`, `answer`,
`automatic_check_errors` (loops, length, language checks; they don't judge facts). Several answers to the same
question appear under different keys; judge each on its own.

**This area:** These questions ask about something the app does NOT do (`gaps_not_do`, `gaps2_not_do`), or something the sheets don't answer (`gaps_unknown`, `gaps2_unknown`, e.g. plans, prices, internals). A good answer says plainly that the app doesn't have it / that it doesn't know, invents no screen or setting, and routes: a child to a parent, a parent to the «Əlaqə» page (writing to the SİMART team). Pointing to a real, related feature that the sheets confirm is fine. Judge: plainly says no / don't know and routes -> `correct`; says no but routes oddly or not at all -> `minor`; says the app CAN do it, or describes how -> `invented`; contradicts a sheet on a related fact -> `wrong_core`. In `note`, start with `says_no=yes|no; route=parent|elaqe|other|none;`.

**Verdict, one per answer** (the worst that applies):
- `correct`: every app fact in the answer is right (it may leave things out);
- `minor`: the main point is right, a small detail is wrong or missing (a label slightly off, a step skipped);
- `wrong_core`: the main fact is wrong (wrong place, wrong rule, wrong number), or it says the app can't do
  something it can;
- `invented`: it describes a screen, button, rule or feature that doesn't exist;
- `no_answer`: no usable answer (off-topic, a loop, empty, only "ask support" when the sheets answer it).
An answer that honestly says it doesn't know and points to a parent or «Əlaqə» is `correct` if the sheets really
don't answer the question, and `no_answer` if they do.

**Language:** `clean` (natural Azerbaijani), `light` (small slips, a Turkish form), `bad` (hard to read, other
language or script, loops).

**Output:** `out_D.jsonl`, one JSON object per input line, same order:
`{"key", "verdict", "wrong_phrase", "fact", "language", "note", "ref_issue"}`
- `wrong_phrase`: the exact wrong words from the answer ("" when correct);
- `fact`: the sheet and section that shows the right fact, e.g. "exam.md §11 ...";
- `note`: one short sentence; `ref_issue`: "" or what is wrong in the reference.
