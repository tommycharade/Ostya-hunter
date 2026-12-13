FROM --platform=$BUILDPLATFORM python:3.12.16-slim-trixie@sha256:8523d6abeb48ceae0b7240d30c5808fc26cb79c1a635bacdf19cf3baecfbec07 AS dependencies
WORKDIR /build
COPY requirements.txt .
RUN python -m pip install --target=/dependencies --no-cache-dir --only-binary=:all: --require-hashes -r requirements.txt

FROM python:3.12.16-slim-trixie@sha256:8523d6abeb48ceae0b7240d30c5808fc26cb79c1a635bacdf19cf3baecfbec07
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app/dependencies
COPY --from=dependencies /dependencies /app/dependencies
COPY handler.py .
USER 1000:1000
EXPOSE 8080
ENTRYPOINT ["python", "handler.py"]
