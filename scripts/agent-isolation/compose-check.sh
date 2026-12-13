#!/usr/bin/env bash
# Render both source and release configurations in a clean directory. No cluster or real secrets.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cp docker-compose.yml docker-compose.ostya-release.yml "$temp/"
cd "$temp"
cat > .env <<'VARS'
OSTYA_RELEASE_API_IMAGE=example.invalid/test-api:release
OSTYA_RELEASE_UI_IMAGE=example.invalid/test-ui:release
OSTYA_RELEASE_MCP_IMAGE=example.invalid/test-mcp:release
POSTGRES_ADMIN_USER=owner_fixture
POSTGRES_ADMIN_PASSWORD=migration-only
POSTGRES_IDENTITY_PASSWORD=identity-only
POSTGRES_PASSWORD=runtime-only
POSTGRES_DB=synthetic
NEO4J_USER=synthetic
NEO4J_PASSWORD=unused
VARS
for mode in source release; do
  files=(-f docker-compose.yml)
  if [ "$mode" = release ]; then files+=(-f docker-compose.ostya-release.yml); fi
  env -i PATH="$PATH" HOME="$HOME" docker compose "${files[@]}" config --format json > rendered.json
  python3 - <<'PY'
import json
from pathlib import Path

services = json.loads(Path("rendered.json").read_text())["services"]
migration = services["migrate"]
assert migration["image"] == services["api"]["image"]
assert migration["environment"]["POSTGRES_ADMIN_PASSWORD"] == "migration-only"
assert migration["entrypoint"][-1] == "migrate"
assert services["api"]["depends_on"]["migrate"]["condition"] == "service_completed_successfully"
for name, service in services.items():
    if name in {"migrate", "postgres"}:
        continue
    assert "migration-only" not in json.dumps(service), name
    if name in {"api", "worker", "worker-beat"}:
        assert service["environment"]["POSTGRES_IDENTITY_PASSWORD"] == "identity-only", name
        assert service["environment"]["OSTYA_DB_PHASE"] == "runtime", name
    else:
        for value in ("identity-only", "runtime-only"):
            assert value not in json.dumps(service), name
PY
  echo "$mode database credential separation passed"
done
