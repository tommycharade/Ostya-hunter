#!/usr/bin/env bash
# Private throwaway network. No host ports, customer .env files or AWS credentials.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
: "${API_IMAGE:?Set API_IMAGE to the local Prowler API test image}"
net="ostya-isolation-$(openssl rand -hex 6)"
db="$net-pg"
trap 'docker rm -f "$db" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true' EXIT
docker network create --internal "$net" >/dev/null
export POSTGRES_ADMIN_PASSWORD="$(openssl rand -hex 24)"
export POSTGRES_IDENTITY_PASSWORD="$(openssl rand -hex 24)"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export DJANGO_SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32 | tr '/+' '_-')"
export SECRET_KEY="$(openssl rand -hex 45)"
docker run -d --name "$db" --network "$net" --network-alias database --memory=210m  -e POSTGRES_DB=isolation -e POSTGRES_PASSWORD="$POSTGRES_ADMIN_PASSWORD"  postgres:16-alpine -c shared_buffers=24MB >/dev/null
for i in {1..40}; do
 if docker exec "$db" pg_isready -U postgres -d isolation >/dev/null;then break;fi
 sleep 1
done
base=(--rm --network "$net" --memory=820m --cpus=1.6 -e POSTGRES_HOST=database -e POSTGRES_DB=isolation -e POSTGRES_PORT=5432
 -e POSTGRES_USER=tenant_runtime -e POSTGRES_PASSWORD -e POSTGRES_IDENTITY_USER=tenant_identity
 -e DJANGO_SETTINGS_MODULE=config.django.production -e DJANGO_SECRETS_ENCRYPTION_KEY -e SECRET_KEY
 -e DJANGO_ALLOWED_HOSTS=testserver -e DJANGO_DEBUG=false -e NEO4J_HOST=disabled -e NEO4J_PORT=7687
 -e NEO4J_USER=none -e NEO4J_PASSWORD=none -e VALKEY_HOST=disabled -e AWS_EC2_METADATA_DISABLED=true
 -e PYTHONDONTWRITEBYTECODE=1 -e PYTHONPATH=/home/prowler/backend:/src
 -v "$PWD/api/src/backend:/home/prowler/backend:ro" -v "$PWD/prowler:/src/prowler:ro"
 -v "$PWD/scripts/agent-isolation:/suite:ro" --entrypoint /home/prowler/.venv/bin/python)
schema() { docker run "${base[@]}" -e OSTYA_DB_PHASE=migrate -e POSTGRES_ADMIN_USER=postgres -e POSTGRES_ADMIN_PASSWORD -e POSTGRES_IDENTITY_PASSWORD "$API_IMAGE" manage.py "$@"; }
schema migrate --noinput --database admin --verbosity 0
schema agent_database --install
docker run "${base[@]}" -e POSTGRES_IDENTITY_PASSWORD "$API_IMAGE" /suite/acceptance.py

# Check each table separately so one failed grant cannot hide a missing check.
for table in api_discoveryfinding api_discoverydetector; do
  docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -d isolation \
    -c "GRANT SELECT ON $table TO tenant_identity" >/dev/null
  if result=$(docker run "${base[@]}" -e POSTGRES_IDENTITY_PASSWORD "$API_IMAGE" manage.py agent_database 2>&1); then
    echo "Unexpected identity access to $table went undetected" >&2
    exit 1
  fi
  if [[ "$result" != *"Identity connection has access to customer evidence."* ]]; then
    echo "Unexpected error while checking Discovery grants" >&2
    exit 1
  fi
  docker exec "$db" psql -v ON_ERROR_STOP=1 -U postgres -d isolation \
    -c "REVOKE SELECT ON $table FROM tenant_identity" >/dev/null
  echo "Discovery grant drift rejected for $table"
done
