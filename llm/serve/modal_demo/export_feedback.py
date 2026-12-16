#!/usr/bin/env python3
"""Moved to llm/serve/shared/export_feedback.py (shared with the Hugging Face Space); this runs it."""
import pathlib
import runpy
import sys

_SHARED = pathlib.Path(__file__).resolve().parent.parent / "shared"
sys.path.insert(0, str(_SHARED))
if __name__ == "__main__":
    runpy.run_path(str(_SHARED / "export_feedback.py"), run_name="__main__")
else:   # `import export_feedback` from here gets the shared module itself
    import importlib.util
    _spec = importlib.util.spec_from_file_location("simart_export_feedback", _SHARED / "export_feedback.py")
    _mod = importlib.util.module_from_spec(_spec)
    _spec.loader.exec_module(_mod)
    sys.modules[__name__] = _mod
