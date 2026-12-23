#!/usr/bin/env bash
# Kişisel kurulum duman testi: yığın ayakta iken (dc.sh up -d --wait) uçtan uca temel akışı denetler.
# Ağ yalnız loopback. Çerez dosyaya değil başlığa alınır (Secure çerez düz http loopback'te).
# Kullanım: infra/scripts/personal/smoke.sh [port]
set -euo pipefail

readonly PORT="${1:-8790}"
readonly BASE="http://localhost:$PORT"
fail() { echo "DUMAN: BAŞARISIZ — $*" >&2; exit 1; }
ok() { echo "DUMAN: tamam — $*"; }

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

# 1) Açılış sayfası ve yönlendirmeler
[[ "$(code "$BASE/baslat")" == 200 ]] || fail "/baslat 200 değil"
ok "/baslat açılıyor"
loc="$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/sohbet")"
[[ "$loc" == "$BASE/baslat?sonraki=%2Fsohbet" ]] || fail "çerezsiz /sohbet açılışa gitmedi: $loc"
ok "çerezsiz uygulama sayfası açılışa yönleniyor"
loc="$(curl -s -o /dev/null -w '%{redirect_url}' "$BASE/giris")"
[[ "$loc" == "$BASE/baslat?sonraki=%2Fsohbet" ]] || fail "/giris açılışa gitmedi: $loc"
ok "giriş ekranı kişisel açılışla değişti"
loc="$(curl -s -o /dev/null -w '%{redirect_url}' "http://127.0.0.1:$PORT/sohbet")"
[[ "$loc" == "$BASE/sohbet" ]] || fail "127.0.0.1 localhost'a yönlenmedi: $loc"
ok "127.0.0.1 -> localhost"

# 2) Yönetim yüzeyi yok
[[ "$(code "$BASE/api/v1/admin/users")" == 404 ]] || fail "yönetim API'si açık"
[[ "$(code "$BASE/ready")" == 404 ]] || fail "/ready dışarı açık"
ok "yönetim ve iç uçlar kapalı"

# 3) Yerel oturum
[[ "$(code -X POST -H 'Origin: https://kotu.example' "$BASE/api/personal/session")" == 403 ]] \
  || fail "yabancı köken kabul edildi"
hdrs="$(mktemp)"
body="$(curl -s -D "$hdrs" -X POST -H "Origin: $BASE" "$BASE/api/personal/session")"
[[ "$body" == *'"ok":true'* ]] || fail "oturum açılamadı: $body"
cookie="$(grep -i '^set-cookie: __Host-eda.session_token=' "$hdrs" | head -1 | sed -e 's/^[Ss]et-[Cc]ookie: //' -e 's/;.*//' | tr -d '\r')"
[[ -n "$cookie" ]] || fail "oturum çerezi yok"
ok "yerel oturum açıldı"

[[ "$(code -H "Cookie: $cookie" "$BASE/api/v1/me")" == 200 ]] || fail "/api/v1/me 200 değil"
keys="$(curl -s -H "Cookie: $cookie" "$BASE/api/v1/ai-keys")"
[[ "$keys" == *'"usable":false'* ]] || fail "API anahtarı durumu beklenmedik: $keys"
[[ "$(code "$BASE/api/v1/me")" == 401 ]] || fail "çerezsiz /me 401 değil"
ok "kimlik zinciri ve API anahtarı durumu (anahtar yok)"

# 4) Sayfa çerezle açılır
[[ "$(code -H "Cookie: $cookie" "$BASE/sohbet")" == 200 ]] || fail "çerezli /sohbet 200 değil"
ok "sohbet sayfası açılıyor"

# 5) Yerel MCP sunucusu (HTTP + stdio köprüsü)
readonly SECRETS_DIR="${EDA_SECRETS_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)/infra/secrets/personal}"
token="$(tr -d '\n' < "$SECRETS_DIR/mcp_token")"
init='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"duman","version":"1"}}}'
list='{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
mcp_h=(-H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream')
[[ "$(code -X POST "${mcp_h[@]}" -d "$init" "$BASE/mcp")" == 401 ]] || fail "anahtarsız /mcp 401 değil"
[[ "$(code -X POST "${mcp_h[@]}" -H 'Authorization: Bearer yanlis-anahtar-yanlis-anahtar-yanlis' -d "$init" "$BASE/mcp")" == 401 ]] \
  || fail "yanlış anahtarlı /mcp 401 değil"
out="$(curl -s -X POST "${mcp_h[@]}" -H "Authorization: Bearer $token" -d "$init" "$BASE/mcp")"
[[ "$out" == *'"name":"eda-hukuk"'* ]] || fail "MCP initialize yanıtı beklenmedik: $out"
out="$(curl -s -X POST "${mcp_h[@]}" -H "Authorization: Bearer $token" -H 'MCP-Protocol-Version: 2025-06-18' -d "$list" "$BASE/mcp")"
for t in hukuk_sor karar_ara karar_getir mevzuat_ara madde_getir kunye_dogrula; do
  [[ "$out" == *"\"$t\""* ]] || fail "MCP aracı listede yok: $t"
done
ok "MCP (HTTP): anahtar kapısı ve 6 araç"
if [[ -n "${EDA_DC:-}" ]]; then
  out="$(printf '%s\n%s\n' "$init" "$list" | $EDA_DC exec -T api node dist/mcp-stdio.js)"
  [[ "$out" == *'"name":"eda-hukuk"'* && "$out" == *'"hukuk_sor"'* ]] || fail "stdio köprüsü yanıtı beklenmedik: $out"
  ok "MCP (stdio köprüsü, docker exec)"
fi

echo "DUMAN: TÜM DENETİMLER GEÇTİ"
