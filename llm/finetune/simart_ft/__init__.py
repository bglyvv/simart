"""SİMART fine-tuning helpers (stdlib only, Python 3.9+).

split.py     reviewed drafts -> fixed train/test split, with a leak check
chat.py      per-turn training examples with assistant-only labels (Qwen3, thinking off)
evalcheck.py validator checks on generated answers, compare.html, summary numbers

Layout: this package sits at llm/finetune/simart_ft, both in the repo and inside the
Kaggle bundle (which mirrors the repo paths). It never reads llm/data/gold.jsonl or
example.jsonl, and it contains no training text: the data is the reviewed drafts.
"""
import pathlib

PKG_DIR = pathlib.Path(__file__).resolve().parent
FT_DIR = PKG_DIR.parent                     # llm/finetune
LLM_DIR = FT_DIR.parent                     # llm
PROMPTS_FILE = LLM_DIR / "data" / "system_prompts.json"
VALIDATOR_FILE = LLM_DIR / "scripts" / "validate_data.py"
SPLITS_DIR = LLM_DIR / "data" / "splits"
FORBIDDEN_INPUTS = ("gold.jsonl", "example.jsonl")
TRAINABLE = ("approved", "edited")
