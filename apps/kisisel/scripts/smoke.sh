#!/usr/bin/env bash
# Kişisel uygulama duman testi (CI ve yerel): derlenmiş arayüzle gerçek süreci başlatır, HTTP
# yüzeyini dışarıdan denetler. Önkoşul: `pnpm --filter @eda/kisisel-ui build`.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${EDA_PORT:-8790}"
BASE="http://127.0.0.1:${PORT}"
DATA_DIR="$(mktemp -d)"
LOG="${DATA_DIR}/sunucu.log"

EDA_DATA_DIR="${DATA_DIR}/veri" EDA_PORT="${PORT}" EDA_NO_BROWSER=1 node src/main.ts >"${LOG}" 2>&1 &
PID=$!
trap 'kill "${PID}" 2>/dev/null || true' EXIT

for _ in $(seq 1 50); do
  curl -fsS "${BASE}/api/durum" >/dev/null 2>&1 && break
  sleep 0.2
done

fail() {
  echo "HATA: $*" >&2
  cat "${LOG}" >&2
  exit 1
}

curl -fsS "${BASE}/api/durum" | grep -q '"configured":false' || fail "durum yanıtı beklenmedik"

headers="$(curl -sS -D - -o "${DATA_DIR}/index.html" "${BASE}/")"
grep -q 'E.D.A. Hukuk' "${DATA_DIR}/index.html" || fail "arayüz sunulmadı (ui/out derlendi mi?)"
grep -qi "^content-security-policy: script-src 'self' 'sha256-" <<<"${headers}" || fail "HTML CSP özetleri yok"
grep -qi 'unsafe-inline' <<<"$(grep -i '^content-security-policy' <<<"${headers}" | cut -d';' -f1)" \
  && fail "betiklerde unsafe-inline var"

chunk="$(grep -o '/_next/static/[^"]*\.js' "${DATA_DIR}/index.html" | head -n 1)"
[ -n "${chunk}" ] || fail "betik parçası bulunamadı"
curl -fsS -D - -o /dev/null "${BASE}${chunk}" | grep -qi '^content-type: text/javascript' \
  || fail "statik betik yanlış türle sunuldu"

code="$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://kotu.example' "${BASE}/api/sohbetler")"
[ "${code}" = "403" ] || fail "başka siteden istek reddedilmedi (${code})"
code="$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: kotu.example' "${BASE}/api/durum")"
[ "${code}" = "421" ] || fail "yabancı Host reddedilmedi (${code})"

# Gerçek OCR: örnek resim yüklenir, Türkçe metin okunmalı (dil verisi ilk kullanımda indirilir).
ocr="$(curl -sS -F "dosya=@test/fixtures/ocr-ornek.png" -H "Origin: ${BASE}" "${BASE}/api/ekler")"
grep -q '"ocr":true' <<<"${ocr}" || fail "resim okunamadı: ${ocr}"
code="$(curl -s -o /dev/null -w '%{http_code}' -F "dosya=@scripts/smoke.sh" -H "Origin: ${BASE}" "${BASE}/api/ekler")"
[ "${code}" = "415" ] || fail "desteklenmeyen tür reddedilmedi (${code})"

# Dilekçe: sohbet taslağından oluştur, Word indir (geçerli ZIP imzası).
doc_json="$(curl -fsS -X POST -H 'content-type: application/json' -H "origin: ${BASE}" \
  -d '{"markdown":"# Kira Tespit Dilekçesi\n\nKira bedelinin tespitini talep ederiz."}' "${BASE}/api/belgeler")"
doc_id="$(sed -E 's/.*"id":"([0-9a-f-]{36})".*/\1/' <<<"${doc_json}")"
grep -q '"baslik":"Kira Tespit Dilekçesi"' <<<"${doc_json}" || fail "dilekçe oluşturulamadı: ${doc_json}"
curl -fsS -o "${DATA_DIR}/dilekce.docx" "${BASE}/api/belgeler/${doc_id}/word"
[ "$(head -c 2 "${DATA_DIR}/dilekce.docx")" = "PK" ] || fail "Word çıktısı ZIP değil"

# Yedek: SQLite dosyası (anahtarın girmediği birim testte); başka siteden açılış reddedilir; geri yükleme çalışır.
curl -fsS -o "${DATA_DIR}/yedek.db" "${BASE}/api/yedek"
[ "$(head -c 15 "${DATA_DIR}/yedek.db")" = "SQLite format 3" ] || fail "yedek SQLite değil"
code="$(curl -s -o /dev/null -w '%{http_code}' -H 'sec-fetch-site: cross-site' "${BASE}/api/yedek")"
[ "${code}" = "403" ] || fail "yedek başka siteden indirilebildi (${code})"
curl -fsS -H "origin: ${BASE}" -F "dosya=@${DATA_DIR}/yedek.db" "${BASE}/api/yedek/geri-yukle" \
  | grep -q '"dilekce":1' || fail "yedek geri yüklenemedi"

# MCP (HTTP): anahtarsız 401, ayarlardaki anahtarla initialize.
INIT='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"duman","version":"1"}}}'
MCP_H=(-H 'content-type: application/json' -H 'accept: application/json, text/event-stream')
code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "${MCP_H[@]}" -d "${INIT}" "${BASE}/mcp")"
[ "${code}" = "401" ] || fail "MCP anahtarsız kabul edildi (${code})"
token="$(curl -fsS "${BASE}/api/mcp" | sed -E 's/.*"anahtar":"([^"]+)".*/\1/')"
curl -fsS -X POST "${MCP_H[@]}" -H "authorization: Bearer ${token}" -d "${INIT}" "${BASE}/mcp" \
  | grep -q '"name":"eda-hukuk"' || fail "MCP HTTP initialize başarısız"

# MCP (stdio): ayrı süreç, aynı veri klasörü; stdout'ta yalnız JSON-RPC.
stdio_out="$(printf '%s\n' "${INIT}" | EDA_DATA_DIR="${DATA_DIR}/veri" timeout 20 node src/main.ts --mcp 2>/dev/null)"
grep -q '"name":"eda-hukuk"' <<<"${stdio_out}" || fail "MCP stdio initialize başarısız: ${stdio_out}"

perm="$(stat -c '%a' "${DATA_DIR}/veri")"
[ "${perm}" = "700" ] || fail "veri klasörü izni ${perm}"

echo "Kişisel uygulama duman testi geçti (${BASE})."
