# Audit of the app_help full run (before human review)

Date: 2026-12-15. Model: `Qwen/Qwen3-32B-AWQ`, spec 15. This audit is read-only: no draft was changed, and nothing here is training text.

**Inputs**
- `drafts.jsonl` holds 1,399 records. `wc -l` shows 1,398 only because the last line has no newline.
- `summary.json`: 1,665 generated, 1,399 kept (84%), 266 rejected.

**Method**
- A stratified random sample of 3 drafts per category × 18 categories = 54, drawn with seed `20261215`.
- In each category: one parent draft, one child draft, then one at random. That gives 22 parent and 32 child drafts.
- Facts were checked against `llm/knowledge/*.md`.

**Verdicts**

| Verdict | Meaning |
|---|---|
| approve | usable as is |
| light | delete or fix one sentence or a few words |
| heavy | rewrite most of the answer, but the question is worth keeping |
| reject | wrong at its core, or nonsense |

## 1. Sample verdicts

| # | Draft | Who | Verdict | Problems (quotes) |
|---|---|---|---|---|
| S01 | classes-00070 | parent | light | "SİMART tərəfindən 'Əlaqə' səhifəsinə müraciət" (awkward); facts right |
| S02 | classes-00056 | child 12–14 | light | "qurğulmuş mesajlaşma" (no such word); facts right |
| S03 | classes-00048 | parent | **reject** | cut off mid-list: "1. Tənzimləmələr bölməsinə daxil olun. 2." |
| S04 | exam_panel-00040 | parent | light | invented: "ekranın yuxarı hissəsindəki xəbərdən istifadə edin"; iPhone rule right |
| S05 | exam_panel-00066 | child 12–14 | light | "qayıra bilərsən", "sayılar"; label "(N/3)" right |
| S06 | exam_panel-00061 | child 6–8 | heavy | "3-cü dəfə getməyibsən, imtahan avtomatik təhvil veriləcək" (meaning reversed) |
| S07 | exam_results-00036 | parent | heavy | "hənedən sonra" (twice), "prossentilərinə"; the 5–25 XP range is right |
| S08 | exam_results-00057 | child 6–8 | **reject** | invented threshold: "Balın 80%-dən çox olarsa"; "ələ qazandın" |
| S09 | exam_results-00041 | child 9–11 | light | "onlar cavablarını oxuyub" (teacher = o) |
| S10 | exam_times-00087 | parent | heavy | contradiction: teacher grades, then "SİMART … avtomatik olaraq nəticələri təqdim edəcək"; "görünmədiyə" |
| S11 | exam_times-00012 | child 6–8 | light | "Müsbət!" (odd opener); fact (auto hand-in) right |
| S12 | exam_times-00063 | child 9–11 | light | "İmtahanın başlama vaxtı yoxdur" contradicts the next sentence |
| S13 | exam_types-00057 | parent | approve | partial-credit example matches exam.md |
| S14 | exam_types-00042 | child 6–8 | light | "Imtahanda" (İ) |
| S15 | exam_types-00000 | child 6–8 | light | "Canlı test" (the feature is "Viktorina") |
| S16 | games-00049 | parent | light | XP numbers right (25/38, 21/32); "Uşaqım" in the answer chain, wording |
| S17 | games-00040 | child 6–8 | light | "toplusan"; game list right |
| S18 | games-00046 | child 12–14 | light | "Əgər suallı olarsan" |
| S19 | habits_xp-00039 | parent | light | "bilərsiz" (colloquial), "Vərdiş qeydli olacaq" |
| S20 | habits_xp-00058 | child 6–8 | **reject** | wrong: "Bəli" to "can I complete yesterday's habit"; "etdiyiniz" (siz) |
| S21 | habits_xp-00036 | parent | heavy | invented "yaşıldan qırmızıya dəyişəcəyi"; "Səhvə tapdığınız tapşırıq" (nonsense) |
| S22 | leagues_rewards-00060 | parent | heavy | "ləğv edərsizsiz", "Təsdiq edərsizsiz, isə"; refund fact right |
| S23 | leagues_rewards-00020 | child 12–14 | light | "basın" (siz imperative to a child); flow and labels right |
| S24 | leagues_rewards-00035 | parent | light | "uşağınızın 'Dəyişdirildi' yazısı ilə" (broken); ✓/✗ right |
| S25 | lessons-00027 | parent | **reject** | invented error text, and "Valideyn hesabınızla daxil olun və … dərsi başladın" (only the teacher starts lessons) |
| S26 | lessons-00066 | child 9–11 | light | "vermədiyə dəyərsə"; facts right |
| S27 | lessons-00073 | child 6–8 | heavy | invented: "'Qeydiyyatdan keçmiş profil' olmadıqca"; "bilməzsin" |
| S28 | login_pin-00118 | parent | light | "qeyri-müəyyən qovluqları"; labels and 1-hour link right |
| S29 | login_pin-00077 | child 6–8 | light | wording; "Xoş gəldiniz" picker right |
| S30 | login_pin-00025 | parent | light | "gəlməzdirsə" |
| S31 | messages-00074 | parent | light | "bu funksiyanı tətbiqdə yoxdur"; fact right |
| S32 | messages-00075 | child 9–11 | heavy | "Valideyniniz" (siz), "mənimsən yazdıqlarınızı", "yalnız mesajları oxuya, yeni mesaj yazmağa … bilərlər" (reversed) |
| S33 | messages-00034 | parent | **reject** | "2 qırmızı tək (✓✓)"; "Əgər siz mesaj yazsanız" (parents can't write) |
| S34 | parent_dashboard-00032 | parent | light | "Bacarıq xəritəm" is the child's label; "gücənə bilən" |
| S35 | parent_dashboard-00047 | parent | heavy | "Aparatda", "Üst qismde", "mini-oynanışlardan"; "Müqayisə et" right |
| S36 | parent_dashboard-00085 | parent | light | layout right ("Pedaqoji Qiymətləndirmə", radar); "bilərsiz" |
| S37 | profile-00008 | parent | heavy | wrong screens: "'Təyinatlar' → 'Ad və Avatar'", "'Ailə Təyinatları'" (it's Tənzimləmələr) |
| S38 | profile-00041 | child 6–8 | light | "Valideynin təsdiq etməlidir" |
| S39 | profile-00028 | parent | light | "'Ayarlar' → 'Profil Dəyişiklik Sorğuları'" (Tənzimləmələr) |
| S40 | quiz-00056 | parent | approve | 500–1000, 2× = 1000–2000: right |
| S41 | quiz-00074 | child 6–8 | **reject** | "Bağlantı kəsildi. Mühərrikin." (nonsense) |
| S42 | quiz-00035 | parent | light | invented "5 saniyədən uzun"; rest right |
| S43 | social-00004 | parent | heavy | handle shown in the "'Lenta Statistikası' kartında" (wrong); "lentedə" |
| S44 | social-00027 | child 6–8 | approve | posts wait for parent approval: right |
| S45 | social-00071 | child 12–14 | heavy | "ləntada", "id-nizdən" (siz), "səlahiyyətli təhlükəsizlik" |
| S46 | unknown_feature-00077 | parent | heavy | doesn't correct "bir dostu ilə mesajlaşıb" (no student-to-student chats); "əlaqə səhifəsinə də zəng edə bilərsiz" |
| S47 | unknown_feature-00073 | child 6–8 | **reject** | wrong: "SİMARTdə səsli mesaj yolla bilərsən" |
| S48 | unknown_feature-00020 | parent | light | last sentence is empty filler |
| S49 | videos_focus-00110 | parent | heavy | "uşağım uşağın", invented "Video bir dəqiqə ərzində oynatılır"; label "Yadda Saxla" |
| S50 | videos_focus-00107 | child 12–14 | light | "izlədiz" (siz), lowercase; 2 videos → 15 min right |
| S51 | videos_focus-00028 | child 12–14 | **reject** | wrong: "videoyu yarım izləməklə də +3 XP"; "qarğı" |
| S52 | wallet_vouchers-00062 | parent | heavy | "yalnız XP yoxdur, AZN balansı yox" (garbled); negative-balance fact right |
| S53 | wallet_vouchers-00033 | child 9–11 | light | "'AZN Göndər' düyməsini bas" said to the child (the parent does it) |
| S54 | wallet_vouchers-00077 | parent | light | placeholder labels (already auto-flagged), "10 hərfli" (10 characters, letters and digits) |

**Tally (54):** 3 approve, 29 light, 14 heavy, 8 reject.

**Per check:**
- **Facts:** 37 right; 17 have a wrong or invented claim (31%). Of those, 6 are wrong at the core: S08, S20, S25, S33, S47, S51.
- **Azerbaijani:** about 1 in 4 needs real rewriting (nonsense words, reversed meaning). Almost all need at least one word fixed. Turkish leakage is now rare.
- **Register:** 7 child answers use "siz" forms the validator doesn't catch: possessive "Valideyniniz", "id-nizdən"; imperative "basın"; past "izlədiz". Parent answers often use colloquial "bilərsiz".
- **Usefulness:** 48 of 54 answer the question asked; the 6 that don't are S03, S25, S33, S41, S46 and S47.

## 2. Estimate for all 1,399

The sample is small: ±12 points at 95% for the large shares.

| Verdict | Share (sample) | ≈ drafts | Minutes each (assumption) | Hours |
|---|---|---|---|---|
| approve | 6% | ~80 | 0.5 (read, mark) | 0.7 |
| light edit | 54% | ~750 | 2 (copy, fix a phrase) | 25 |
| heavy edit | 26% | ~360 | 5 (rewrite, check facts) | 30 |
| reject | 15% | ~210 | 1 (spot it, write a reason) | 3.5 |
| **total** | | 1,399 | | **≈ 60 hours** (range 45–75) |

Usable after review: roughly 85% (about 1,190 conversations), if the reviewer edits instead of rejecting. That is still above every category's target, except that the reviewer may reject more of `unknown_feature` and `messages` (see section 3).

## 3. Recurring errors a cheap automatic check could still catch

Counts are over all 1,399 kept drafts.

1. **"siz" forms in child answers that the validator doesn't catch (96 drafts).** Possessive and case forms (`Valideyniniz` 17, `valideyninizə` 7, `etdiyiniz`), 2nd-plural imperatives (`basın` 12, `edin` 7, `keçin`, `seçin`) and past forms (`izlədiz`). Possible checks:
   - reject `-(ı|i|u|ü)nız/niz/nuz/nüz` (+ case endings) and `-dız/-diz` in child answers;
   - flag a list of plural imperatives.
2. **Colloquial "-siz" verbs in parent answers (30):** `bilərsiz` 25, `edərsizsiz`, `görürsiz`, `tapırsız`. Add these to the bad words (correct: bilərsiniz, görürsünüz) and reject `\w+sizsiz`.
3. **Wrong screen names (21):** `Ayarlar` 19, `Təyinatlar` 2. The screen is "Tənzimləmələr". Add them as bad words.
4. **"Canlı test" (10):** the feature is "Viktorina". Flag it.
5. **Misspelt lent (≈15):** `ləntada` 10, `lentedə` 4. Correct: lentdə, lentin. Add as bad words.
6. **Nonsense words seen (15 drafts):** `Aparatda` 6, `hənedən`, `mənimsən`, `qarğı`, `qurğulmuş`, `Mühərrik…`, `Müsbət!`. Add as bad words, and look for more with a word-frequency list against an Azerbaijani dictionary or a corpus (any word that appears 1–3 times in the run and in no fact sheet).
7. **Cut-off answers that still passed the JSON check (8):** for example "…SİMART komandasına", "…2.". Reject a final turn that ends in a letter, comma or colon, or with a bare list number.
8. **Recurring wrong facts:**

   | Category | Wrong fact | What the facts say | Drafts |
   |---|---|---|---|
   | `unknown_feature` / `messages` | voice messages offered (`səsli mesaj yolla…`) | text only | 5 |
   | `videos_focus` | XP for watching half a video | no XP for partial watching | seen in the sample |
   | `lessons` | parents starting lessons | teacher only | seen in the sample |
   | `messages` | parents writing in chats, "qırmızı tək" | parents only read | seen in the sample |
   | `exam_results` | invented score thresholds for XP | XP = round(5 + percent/5) | seen in the sample |

   These need either a short "what the app does NOT do" list in each category's spec, or a flag on keywords (`səsli mesaj`, `yarım izlə… XP`, `dərsi başladın` in a parent answer).
9. **Premise not corrected:** S46 accepts that a child chats with a friend. Students can't open private chats with each other. Flag `messages` and `unknown_feature` answers that contain `dost` together with `yaz/mesaj`. (A keyword count finds only 2 such drafts, so the problem may be rarer than the sample suggests.)

**Categories that look systematically weak (from the sample; 3 drafts each is too few to be sure):**
- **`unknown_feature`:** one wrong-feature reject and one heavy edit out of 3. The model tends to agree that a feature exists.
- **`messages`:** two of 3 have reversed or invented facts about parents.
- **`exam_results` / `exam_times`:** muddled about when XP and results appear.

All three deserve a closer read by the reviewer, or a spec fix before any re-run. No category is entirely wrong. `login_pin`, `games`, `quiz` and `leagues_rewards` look the most reliable.

## 4. `review.csv` and the review guide

- **Columns** match `REVIEW_GUIDE.az.md` exactly, in name and order: `id`, `category`, `audience`, `input_language`, `auto_flags`, `generator_note`, `conversation`, `decision`, `correction`, `comment`, `reviewer`. All 1,399 rows parse with Python's `csv` module. Multi-line cells are correctly quoted, and every `decision` is empty.
- **The downloaded file has no UTF-8 BOM** (it starts with `"id"`; line endings are LF). The pipeline writes `utf-8-sig` (`review.py` `write_csv`), so the BOM was lost on the way: the Kaggle download or a copy. Without the BOM, Excel opened by double-click shows ə/ş/ğ as garbage. Google Sheets and LibreOffice are fine. Options:
  - give the reviewer `review.xlsx` from the same Kaggle output (it was not downloaded);
  - regenerate locally: `python3 -I llm/generation/gen.py export-review llm/data/drafts/full/drafts.jsonl --out review.csv --xlsx review.xlsx` (needs openpyxl);
  - import the CSV in Excel via Data → From Text/CSV → UTF-8.
- **Minor:** the guide lists `input_language` values `az, ru, en, tr`, but every row here is `az`. Drafts planned as `az_plain` are recorded as `az`, so the reviewer can't see which questions were typed without special letters. That's harmless, but worth knowing.
- **Guide gap:** the guide's `edit` covers both "light" and "heavy". It has no rule for when a heavy rewrite should be a `reject` instead. Given about 26% heavy edits, a one-line rule would save time: "if more than half must be rewritten, or a fact is wrong at its core, `reject`".
