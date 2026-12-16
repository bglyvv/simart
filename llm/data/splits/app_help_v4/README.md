# Fine-tuning split `app_help_v4` (app facts in the system prompt)

Made by `python3 -I llm/finetune/prep.py facts-split` from the split `app_help_v1`: the same records and the same train/test sides (plus the extra records below).
Each record's system prompt is followed by the fact block that `simart_ft/retrieve.py` (`facts_for`) gives its user turns: up to 3 sections within 4500 characters, plus one "What the app does NOT do" section for a question that asks whether something exists or is possible, and one rule line (child or parent). `rag.system_chars` marks where the plain prompt ends.

- Train **1060**, test **118**; same ids as `app_help_v1`: no (see below)
- Fact block: mean 3401 characters, max 5707; "does NOT do" slot used in 217 records
- Retrieval sha256 (retrieve.py + fact sheets): `6b20ac4265bffd11…`
- Replaced records (corrected answers): 14
- Extra records: 226
- Dropped from train as near-duplicates of test: 10

Rule line, child:

> Yalnız bu faktlara əsasən cavab ver. Faktlarda olmayan düymə, səhifə və ya bölmə adı çəkmə. Faktlarda cavab yoxdursa, bilmədiyini açıq de və uşağa bunu valideyninə deməyi məsləhət gör. Faktlar ingiliscədir, cavabı Azərbaycan dilində yaz.

Rule line, parent:

> Yalnız bu faktlara əsasən cavab ver. Faktlarda olmayan düymə, səhifə və ya bölmə adı çəkmə. Faktlarda cavab yoxdursa, bilmədiyini açıq de və valideynə «Əlaqə» səhifəsindən SİMART komandasına yazmağı təklif et. Faktlar ingiliscədir, cavabı Azərbaycan dilində yaz.

| Category | Train | Test |
|---|---|---|
| classes | 35 | 4 |
| exam_panel | 41 | 4 |
| exam_results | 55 | 6 |
| exam_times | 50 | 6 |
| exam_types | 44 | 5 |
| games | 62 | 7 |
| gaps2_not_do | 34 | 4 |
| gaps2_unknown | 39 | 5 |
| gaps_not_do | 64 | 7 |
| gaps_unknown | 56 | 7 |
| habits_xp | 63 | 7 |
| leagues_rewards | 52 | 6 |
| lessons | 39 | 4 |
| login_pin | 73 | 8 |
| messages | 46 | 5 |
| parent_dashboard | 50 | 6 |
| profile | 29 | 3 |
| quiz | 41 | 4 |
| social | 37 | 4 |
| unknown_feature | 36 | 4 |
| videos_focus | 76 | 8 |
| wallet_vouchers | 38 | 4 |

| Audience | Train | Test |
|---|---|---|
| child_12_14 | 155 | 16 |
| child_6_8 | 208 | 22 |
| child_9_11 | 182 | 21 |
| parent | 515 | 59 |
