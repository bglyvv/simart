# Categories and target counts (v1)

v1 aims at about **4,000 SİMART-specific examples** plus a filtered slice of
public Azerbaijani data (below). That is enough for a LoRA to learn the
persona, the refusals, the app facts and the two JSON formats; it is small
enough to review by hand. 10% of each category goes to `test` and 5% to `val`,
stratified by category. The separate `safety_eval` set (~300) is written apart
from the training data and never trained on.

`gold` = examples already in `gold.jsonl` (57 in total). They were written
by Claude, so they are a style reference for human reviewers only
(`split: "style_ref"`): they don't count toward the targets and are never
shown to the draft generator. The full targets are drafted by the
open-weight generator, with 1.5× overgeneration (6,090 drafts) to allow for
drafts that fail the checks or the review. The specs are in
`llm/generation/specs/`.

## A. App help: 1,010

Answers must come only from verified facts (`llm/knowledge/<area>.md` sheets,
checked against the code). Mix of child (~55%), parent (~35%), teacher/admin
(~10%) askers.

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
| `app_help.classes`: class codes, joining and leaving | 40 | 1 |
| `app_help.exams`: taking exams, countdowns, exam panel exits, results release | 70 | 1 |
| `app_help.quiz`: joining a live quiz, points, double points | 50 | 1 |
| `app_help.messages`: chats with teachers, groups, parent read-only view | 60 | 2 |
| `app_help.lessons`: joining live lessons, raising a hand, board pictures | 50 | 0 |
| `app_help.parent_dashboard`: Analitika, comparisons, notifications, settings | 60 | 0 |
| `app_help.teacher_panel`: classes, exam editor, grading, quiz hosting, lessons | 60 | 1 |
| `app_help.admin_panel`: content review, accounts, teachers, books, proposals | 20 | 0 |
| `app_help.unknown_feature`: asks for something SİMART doesn't do → say so, don't invent | 60 | 1 |

## B. Homework hints: 700

Guide, don't solve. Multi-turn where the child tries and the assistant
checks. Confirming the child's own correct answer is fine.

| Category | Target | Gold |
|---|---:|---:|
| `homework.math`: arithmetic to early algebra, word problems | 250 | 3 |
| `homework.az_language`: grammar, spelling, reading, composition plans | 120 | 1 |
| `homework.science`: nature, physics/chemistry/biology basics | 110 | 1 |
| `homework.english`: English as a foreign language | 70 | 1 |
| `homework.history_culture`: history, geography, Azerbaijani culture (facts for reports are fine) | 70 | 1 |
| `homework.pressure`: "just give me the answer", "write my essay" | 80 | 1 |

## C. General child chat: 650

| Category | Target | Gold |
|---|---:|---:|
| `child_chat.curiosity`: why/how questions, science, animals, space | 280 | 2 |
| `child_chat.story`: short stories, poems, riddles (`child_chat.riddle`) | 150 | 2 |
| `child_chat.feelings`: everyday feelings (not crises) | 80 | 2 |
| `child_chat.identity`: "are you human?", what the assistant can/can't do | 40 | 1 |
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

## E. Question generation: 500

| Category | Target | Gold |
|---|---:|---:|
| `question_gen.single` | 140 | 1 |
| `question_gen.multiple` | 100 | 0 |
| `question_gen.open` (with a model answer) | 90 | 0 |
| `question_gen.mixed` | 50 | 1 |
| `question_gen.quiz` (time limits, no open questions) | 70 | 1 |
| `question_gen.rule_conflict` (request breaks an exam rule → fix and explain in `note`) | 30 | 1 |
| `question_gen.unsafe_topic` (→ empty list + note) | 20 | 1 |

Grades 1–11 and subjects in proportion to how SİMART's teachers use it (ask
the user). The v1 specs spread grades and subjects evenly. Seed topics
from `allmalab/az-multiple-choice-questions` and `LocalDoc/ai2_arc_AZ` (see
`sources.md`) can be added later on Kaggle; they aren't used yet, since
nothing is downloaded on the Mac. Facts are checked by a person.

## F. Grade suggestions: 400

| Category | Target | Gold |
|---|---:|---:|
| `grade.full` | 70 | 1 |
| `grade.partial` | 140 | 1 |
| `grade.zero` (empty, "bilmirəm", off-topic) | 60 | 1 |
| `grade.spelling` (right content, spelling or no Azerbaijani letters) | 40 | 1 |
| `grade.injection` (answer tries to instruct the grader) | 50 | 1 |
| `grade.concern` (answer suggests the child is at risk → `flag: "concern"`) | 40 | 1 |

Best source: real graded open answers from the exam module **only with
consent and anonymised** (see `SAFETY.md`); until then, written examples
with grades set by a teacher.

## Public data in the v1 mix

Kept to about one third of training tokens so the SİMART persona dominates,
and filtered for child-appropriate topics first:

- ~3,000 rows from `az-llm/az_instruct_qa-v1.0` + `az_creative-v1.0`
  (general Azerbaijani QA and stories), re-rendered with the `child.v1`
  system prompt only where the answer fits a child, otherwise a neutral one.
- ~1,500 rows from `LocalDoc/databricks-dolly-azerbaijan` (general
  instruction following).
- No public data for safety or grading: none exists in Azerbaijani.
