#!/usr/bin/env bash
# Kişisel kurulum compose sarmalayıcısı (kaynak ağacından). Sürüm paketindeki eda.sh aynı katmanları kullanır.
# İlk çağrıda env dosyası ve sırlar hazırlanır. Kaynaktan derlemek için: EDA_LOCAL_BUILD=1 (imajlar eda/*:dev).
# Kullanım: infra/scripts/personal/dc.sh <docker compose argümanları...>   (ör. up -d --wait, down, logs -f api)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
readonly ROOT
readonly ENVFILE="$ROOT/infra/compose/env/personal.env"
readonly SECRETS="$ROOT/infra/secrets/personal"

[[ -f "$ENVFILE" ]] || cp "$ROOT/infra/compose/env/personal.env.example" "$ENVFILE"
if [[ ! -s "$SECRETS/derived.env" ]]; then
  docker run --rm -u "$(id -u):$(id -g)" -v "$ROOT/infra:/infra" node:24-alpine \
    node /infra/scripts/personal/gen-secrets.mjs /infra/secrets/personal
fi

overrides=()
if [[ "${EDA_LOCAL_BUILD:-0}" == 1 ]]; then
  overrides=(EDA_IMAGE_PREFIX=eda EDA_TAG=dev)
fi

EDA_SECRETS_DIR="$SECRETS"
export EDA_SECRETS_DIR
exec env "${overrides[@]}" docker compose --project-directory "$ROOT/infra/compose" -p eda-kisisel \
  --env-file "$ENVFILE" --env-file "$SECRETS/derived.env" \
  -f "$ROOT/infra/compose/compose.yaml" -f "$ROOT/infra/compose/compose.personal.yaml" "$@"
