FROM ghcr.io/astral-sh/uv:0.9.26 AS uv
FROM python:3.12.12-slim-bookworm
COPY --from=uv /uv /bin/uv
WORKDIR /app
COPY pyproject.toml uv.lock ./
RUN uv sync --locked --no-dev --no-cache && .venv/bin/python -c "import spacy; spacy.load('en_core_web_sm')"
COPY scanner ./scanner
ENV PYTHONDONTWRITEBYTECODE=1 UV_OFFLINE=1 OMP_NUM_THREADS=2
USER 65532:65532
ENTRYPOINT ["/app/.venv/bin/python","-m","scanner"]
