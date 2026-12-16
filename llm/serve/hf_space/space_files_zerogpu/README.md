---
title: SIMART tester
emoji: 💬
colorFrom: purple
colorTo: blue
sdk: gradio
sdk_version: 5.50.0
python_version: "3.12"
app_file: llm/serve/hf_space/zerogpu_app.py
pinned: false
short_description: Test page for the SİMART family-app help assistant
# Hardware: ZeroGPU, chosen in the Space settings (it can't be set here). Visibility: Protected.
---

# SİMART help assistant: test page

A test page for a few invited testers; it needs a tester code. It runs Qwen3-4B with a fine-tuned LoRA
adapter and the app's fact sheets, on ZeroGPU. Answers can be wrong. Please don't type personal details.

Built from `llm/serve/` in the SİMART repo by `llm/serve/hf_space/package_space.py`; don't edit these files here.
