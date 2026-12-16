# SİMART tester Space (Docker SDK, CPU basic). Built by Hugging Face from the files package_space.py writes.
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 HF_HUB_DISABLE_TELEMETRY=1 \
    CMAKE_ARGS="-DGGML_NATIVE=OFF -DGGML_AVX2=ON -DGGML_FMA=ON -DGGML_F16C=ON"
# build tools only for the case where no prebuilt llama-cpp-python wheel fits (then pip compiles it,
# for generic AVX2 CPUs, not the build machine's own CPU)
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake \
    && rm -rf /var/lib/apt/lists/*

RUN useradd -m -u 1000 user
WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt --extra-index-url https://abetlen.github.io/llama-cpp-python/whl/cpu

COPY --chown=user . /app
USER user
ENV HOME=/home/user FEEDBACK_DIR=/tmp/feedback MODEL_DIR=/tmp/models
EXPOSE 7860
CMD ["python", "llm/serve/hf_space/space_app.py"]
