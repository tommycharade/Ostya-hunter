FROM python:3.12.16-slim-trixie@sha256:8523d6abeb48ceae0b7240d30c5808fc26cb79c1a635bacdf19cf3baecfbec07
WORKDIR /app
COPY workers/remediation/*.py ./workers/remediation/
USER 65532:65532
ENTRYPOINT ["python", "-B", "-m", "workers.remediation.runner"]
