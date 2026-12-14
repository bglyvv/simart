"""SİMART draft-data pipeline (stdlib only, Python 3.9+).

The training text is drafted by an open-weight model (see ../README.md and
llm/README.md) and reviewed by a native Azerbaijani speaker. This package
only builds the generator prompts, checks and cleans the drafts, and moves
them through review. It never contains training examples itself, and it
never reads llm/data/gold.jsonl or example.jsonl (Claude-written style
references that must not reach the generator or a training run).

Layout assumption: this package sits at llm/generation/simart_gen, both in
the repo and inside the Kaggle bundle (which mirrors the repo paths).
"""
import pathlib

PKG_DIR = pathlib.Path(__file__).resolve().parent
GEN_DIR = PKG_DIR.parent            # llm/generation
LLM_DIR = GEN_DIR.parent            # llm
SPECS_DIR = GEN_DIR / "specs"
KNOWLEDGE_DIR = LLM_DIR / "knowledge"
PROMPTS_FILE = LLM_DIR / "data" / "system_prompts.json"
VALIDATOR_FILE = LLM_DIR / "scripts" / "validate_data.py"

# Files that must never be read by the generator side or shipped in the bundle.
FORBIDDEN_INPUTS = ("gold.jsonl", "example.jsonl")

SOURCE_DRAFT = "qwen_draft"
SOURCE_EDITED = "qwen_draft+human_edit"
