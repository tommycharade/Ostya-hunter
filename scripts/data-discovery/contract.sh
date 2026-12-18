#!/usr/bin/env bash
# Local images only. No host ports, AWS credentials, real content or external network.
set -euo pipefail
cd "$(dirname "$0")/../.."
# The preview API and scanner ship from different build contexts.
cmp api/src/backend/data_discovery/custom.py services/data-scanner/scanner/custom.py
: "${API_IMAGE:?Set API_IMAGE to a local Hunter API test image}"
: "${SCANNER_IMAGE:?Set SCANNER_IMAGE to the candidate scanner image}"
umask 077
base=$(mktemp -d)
net="discovery-contract-$(openssl rand -hex 6)"
cleanup() {
    docker rm -f "$net-api" "$net-worker" "$net-db" "$net-cache" >/dev/null 2>&1 || true
    docker network rm "$net" >/dev/null 2>&1 || true
    rm -rf -- "$base"
}
trap cleanup EXIT
# Two unprivileged container users share this mailbox inside a private directory.
mkdir -m 0777 "$base/wire"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export SECRET_KEY="$(openssl rand -hex 32)"
export DJANGO_SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32 | tr '/+' '_-')"
docker network create --internal "$net" >/dev/null
docker run --pull never -d --name "$net-db" --network "$net" --network-alias database \
    --memory=350m -e POSTGRES_USER=prowler_admin -e POSTGRES_PASSWORD \
    postgres:16-alpine -c shared_buffers=32MB >/dev/null
docker run --pull never -d --name "$net-cache" --network "$net" --network-alias valkey \
    --memory=128m valkey/valkey:8-alpine valkey-server --save "" --appendonly no >/dev/null
for _ in {1..40}; do
    if docker exec "$net-db" pg_isready -U prowler_admin -d postgres >/dev/null; then break; fi
    sleep 1
done
docker run --pull never -d --name "$net-worker" --network none --memory=1500m --cpus=1.2 \
    --read-only --tmpfs /tmp -e AWS_EC2_METADATA_DISABLED=true -v "$base/wire:/wire" \
    -v "$PWD/scripts/data-discovery/contract_worker.py:/app/verify.py:ro" \
    --entrypoint /app/.venv/bin/python "$SCANNER_IMAGE" /app/verify.py >/dev/null
docker run --pull never --name "$net-api" --network "$net" --memory=1650m --cpus=1.7 \
    -e POSTGRES_HOST=database -e POSTGRES_PASSWORD -e POSTGRES_USER=prowler_admin \
    -e DJANGO_SETTINGS_MODULE=config.django.testing -e SECRET_KEY -e DJANGO_SECRETS_ENCRYPTION_KEY \
    -e DJANGO_ALLOWED_HOSTS=localhost,127.0.0.1,testserver -e AWS_EC2_METADATA_DISABLED=true \
    -e PYTHONDONTWRITEBYTECODE=1 -e PYTHONPATH=/home/prowler/backend:/src \
    -v "$base/wire:/wire" -v "$PWD/api/src/backend:/home/prowler/backend:ro" \
    -v "$PWD/prowler:/src/prowler:ro" -v "$PWD/infra/data-discovery:/code/infra/data-discovery:ro" \
    --entrypoint /home/prowler/.venv/bin/python "$API_IMAGE" \
    -m pytest -p no:cacheprovider -o addopts= --create-db -s -q --tb=short api/tests/discovery_worker_contract.py
test "$(docker wait "$net-worker")" = 0
