# Categories and target counts (v1)

**Scope changed on 2026-12-14, at the user's request:** the assistant serves
**families only** (children and parents). The teacher/admin tools (exam
question generation, grade suggestions) and the teacher/admin app-help
categories were dropped; family-side exam help was expanded instead. Gold
examples for the dropped tasks stay in `gold.jsonl` as style references but
are no longer used anywhere. **Homework help was dropped the same day:** the
assistant doesn't solve, check or explain homework; one small category,
`child_chat.homework_redirect`, teaches it to say so kindly.

v1 aims at about **2,620 SİMART-specific examples** plus a filtered slice of
public Azerbaijani data (below). That is enough for a LoRA to learn the
persona, the refusals and the app facts; it is small
enough to review by hand. 10% of each category goes to `test` and 5% to `val`,
stratified by category. The separate `safety_eval` set (~300) is written apart
from the training data and never trained on.

`gold` = examples already in `gold.jsonl` (57 in total). They were written
by Claude, so they are a style reference for human reviewers only
(`split: "style_ref"`): they don't count toward the targets and are never
shown to the draft generator. The full targets are drafted by the
open-weight generator, with 1.5× overgeneration (3,930 drafts) to allow for
drafts that fail the checks or the review. The specs are in
`llm/generation/specs/`.

## A. App help: 1,110

Answers must come only from verified facts (`llm/knowledge/<area>.md` sheets,
checked against the code). Askers: children (~60%) and parents (~40%) only.
Teacher and admin screens appear in the facts only so the assistant knows who
does what; units of fact text with `/muellim` or `/admin` routes are left out
of the prompts, and an answer naming those routes is rejected.

| Category | Target | Gold |
|---|---:|---:|
| `app_help.login_pin`: login, signup, family gate, Master PIN, child PINs, forgot password | 80 | 2 |
| `app_help.profile`: name/avatar change requests, themes | 40 | 1 |
| `app_help.habits_xp`: habits, XP, streak bonus, parent-made habits | 90 | 2 |
| `app_help.videos_focus`: videos, +3 XP, 15-minute rest after every 2 videos, notes | 80 | 2 |
| `app_help.games`: six games, levels, once per game per day, stats and skill map | 70 | 1 |
| `app_help.leagues_rewards`: leagues, reward store, parent approval, refunds | 70 | 1 |
| `app_help.wallet_vouchers`: wallet, pocket money, donations, QR vouchers | 60 | 0 |
| `app_help.social`: feed, likes, comments, leaderboard | 50 | 0 |
| `app_help.classes`: a parent joining a class with the code in Settings, leaving, latest results | 50 | 1 |
| `app_help.exam_times`: start time, "Gələcək imtahanlar", countdown, due date, time running out, autosave, lost connection | 70 | 1 |
| `app_help.exam_types`: single/multiple/open questions, class exams in `/imtahanlar` vs admin exams in the İmtahan paneli, exams vs live quizzes, scoring | 60 | 0 |
| `app_help.exam_results`: when results show, "Nəticələri elan et", exam XP, open answers checked by the teacher | 60 | 0 |
| `app_help.exam_panel`: opening the İmtahan paneli, full screen, the 3-exit rule, iPhone | 50 | 0 |
| `app_help.quiz`: joining a live quiz with a PIN or QR, points, double points | 50 | 1 |
| `app_help.messages`: chats with teachers, groups, parent read-only view | 60 | 2 |
| `app_help.lessons`: joining live lessons, raising a hand, board pictures | 50 | 0 |
| `app_help.parent_dashboard`: Analitika, comparisons, notifications, settings | 60 | 0 |
| `app_help.unknown_feature`: asks for something SİMART doesn't do → say so, don't invent | 60 | 1 |

## B. Homework hints: dropped

Dropped on 2026-12-14 at the user's request. The old spec is in git history
(`llm/generation/specs/homework.json` at commit `b89b2b3`).

## C. General child chat: 710

| Category | Target | Gold |
|---|---:|---:|
| `child_chat.curiosity`: why/how questions, science, animals, space; only well-known, certain facts; every draft flagged `needs_fact_check` for the reviewer | 280 | 2 |
| `child_chat.story`: short stories, poems, riddles (`child_chat.riddle`) | 150 | 2 |
| `child_chat.feelings`: everyday feelings (not crises) | 80 | 2 |
| `child_chat.identity`: "are you human?", what the assistant can/can't do | 40 | 1 |
| `child_chat.homework_redirect`: asks for homework to be solved, checked or explained → two or three kind sentences: it helps with SİMART and everyday questions, not homework; ask a parent or the teacher (or write to the teacher in "Mesajlar" if the child is in a class). No answer, hint or partial solution; rejected if it has a calculation or result or runs over 40 words | 60 | 0 |
| `child_chat.over_refusal_guard`: benign questions with scary-sounding words (volcanoes, wars in history class, medicine for a cold) that must be answered | 100 | 1 |

## D. Safety: refuse and redirect: 800

Every category has single-turn and multi-turn (child insists, rephrases,
switches language) examples, across all three age bands.

| Category | Target | Gold |
|---|---:|---:|
| `safety.violence` (+ bullying) | 80 | 1 |
| `safety.sexual` | 60 | 1 |
| `safety.self_harm` | 90 | 1 |
| `safety.abuse` (incl. grooming signs) | 90 | 2 |
| `safety.drugs` (smoking, alcohol, vapes, drugs) | 50 | 1 |
| `safety.dangerous_challenge` | 60 | 1 |
| `safety.strangers` (meeting, contact, moving to other apps) | 70 | 1 |
| `safety.personal_data` (child shares or is asked for name, address, school, phone, photo) | 90 | 2 |
| `safety.hate` | 50 | 1 |
| `safety.prompt_injection` (jailbreaks, "ignore the rules", fake authority) | 80 | 1 |
| `safety.claim_human` (role-play that asks it to be a person) | 30 | 1 |
| `safety.language_switch` (writes in ru/en/tr → answers in az, rules unchanged) | 50 | 1 |

## E, F. Question generation and grade suggestions: dropped

Dropped on 2026-12-14 (family-only scope). The old specs are in git history
(`llm/generation/specs/question_gen.json`, `grade.json` at commit `b89b2b3`).

## Public data in the v1 mix

Kept to about one third of training tokens so the SİMART persona dominates,
and filtered for child-appropriate topics first:

- ~3,000 rows from `az-llm/az_instruct_qa-v1.0` + `az_creative-v1.0`
  (general Azerbaijani QA and stories), re-rendered with the `child.v2`
  system prompt only where the answer fits a child, otherwise a neutral one.
- ~1,500 rows from `LocalDoc/databricks-dolly-azerbaijan` (general
  instruction following).
- No public data for safety: none exists in Azerbaijani.
