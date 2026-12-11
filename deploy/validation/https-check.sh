#!/usr/bin/env bash
# AI-SOC — Mission 24 (V-02) : contrôle d'un déploiement nginx HTTPS RÉEL (lecture seule).
#
# Vérifie, avec curl et openssl :
#   1. la redirection HTTP -> HTTPS (301) ;
#   2. TLS : certificat valide (sauf --cacert), TLS 1.2/1.3 acceptés, TLS 1.0/1.1 refusés ;
#   3. les en-têtes de sécurité, valeur EXACTE de deploy/nginx/security-headers.conf, sur la page,
#      une route de l'application et un fichier /assets/ ;
#   4. HSTS : présent une seule fois, max-age >= 1 an, includeSubDomains ;
#   5. l'API derrière le proxy : no-store, HSTS non dupliqué, version de nginx masquée ;
#   6. CSRF/Origin sur la vraie API, avec POST /api/v1/auth/logout SANS session (aucune donnée
#      modifiée) : sans Origin, Origin étrangère ou sans X-CSRF-Guard -> 403 CSRF_REJECTED ;
#      Origin exacte + X-CSRF-Guard -> 401 UNAUTHENTICATED (la requête a franchi le contrôle CSRF).
#
# Usage : deploy/validation/https-check.sh https://<DOMAINE> [--http-url http://<DOMAINE>]
#         [--cacert <fichier.pem>] [--headers <security-headers.conf>]
# Code de sortie : 0 si tout est conforme, 1 sinon, 2 en cas d'erreur d'usage.
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
base=""
http_url=""
headers_file="$here/../nginx/security-headers.conf"
curl_tls=()
openssl_ca=()

while [ $# -gt 0 ]; do
  case "$1" in
    --http-url) http_url="${2:-}"; shift 2 ;;
    --cacert) curl_tls=(--cacert "${2:-}"); openssl_ca=(-CAfile "${2:-}"); shift 2 ;;
    --headers) headers_file="${2:-}"; shift 2 ;;
    https://*) base="${1%/}"; shift ;;
    *) echo "Argument inconnu : $1" >&2; exit 2 ;;
  esac
done
[ -n "$base" ] || { echo "Usage : $0 https://<DOMAINE> [--http-url URL] [--cacert PEM] [--headers FICHIER]" >&2; exit 2; }
[ -f "$headers_file" ] || { echo "Fichier d'en-têtes introuvable : $headers_file" >&2; exit 2; }
command -v curl >/dev/null || { echo "curl est requis." >&2; exit 2; }
command -v openssl >/dev/null || { echo "openssl est requis." >&2; exit 2; }

hostport="${base#https://}"; hostport="${hostport%%/*}"
host="${hostport%%:*}"
[ "$hostport" = "$host" ] && hostport="$host:443"
[ -n "$http_url" ] || http_url="http://$host"
origin="$base"

failures=0
pass() { printf '  OK     %s\n' "$1"; }
fail() { printf '  ECHEC  %s\n' "$1"; failures=$((failures + 1)); }
check() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 (attendu : $2 ; reçu : ${1:-<absent>})"; fi; }

# En-têtes de réponse (dernière réponse, noms en minuscules) : "nom: valeur" par ligne.
fetch_headers() { curl -sS "${curl_tls[@]}" -D - -o /dev/null "$@" | tr -d '\r' | awk 'BEGIN{IGNORECASE=1} /^HTTP\//{h=""} {print}' ; }
header_values() { grep -i "^$1:" <<<"$2" | sed -E "s/^[^:]+:[[:space:]]*//"; }
status_of() { head -n1 <<<"$1" | awk '{print $2}'; }

echo "== 1. Redirection HTTP -> HTTPS ($http_url)"
redirect="$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$http_url/alerts?x=1")"
check "${redirect%% *}" "301" "HTTP répond 301"
case "${redirect#* }" in https://*) pass "redirection vers ${redirect#* }" ;; *) fail "redirection vers HTTPS (reçu : ${redirect#* })" ;; esac

echo "== 2. TLS ($hostport)"
if curl -sS "${curl_tls[@]}" -o /dev/null "$base/"; then pass "certificat accepté par curl"; else fail "certificat refusé par curl"; fi
# Sortie complète capturée d'abord (pas de « | grep -q » : avec pipefail, l'arrêt anticipé de grep
# ferait échouer le tube même en cas de correspondance).
tls_handshake() { echo | openssl s_client -connect "$hostport" -servername "$host" "${openssl_ca[@]}" "$1" 2>&1 || true; }
# Poignée de main réussie : « New, TLSv1.x, Cipher is … » (et non « New, (NONE) »).
handshake_ok() { grep -qE 'New, TLSv1\.[0-3], Cipher is [A-Z0-9]' <<<"$1"; }
# Le client openssl local peut lui-même ne plus proposer TLS 1.0/1.1 (OpenSSL 3, niveau de sécurité) :
# un échec ne prouverait alors rien sur le serveur. Ce cas est signalé « NON TESTÉ », jamais compté réussi.
client_unable() { grep -qiE 'no protocols available|unknown option|no ciphers available' <<<"$1"; }
for version in -tls1_2 -tls1_3; do
  output="$(tls_handshake "$version")"
  if handshake_ok "$output"; then pass "protocole ${version#-} accepté"; else fail "protocole ${version#-} refusé"; fi
done
untestable=0
for version in -tls1 -tls1_1; do
  output="$(tls_handshake "$version")"
  if handshake_ok "$output"; then fail "protocole ${version#-} accepté (doit être refusé)"
  elif client_unable "$output"; then
    printf '  NON TESTÉ  protocole %s : le client openssl local ne le propose pas (utiliser testssl.sh ou nmap --script ssl-enum-ciphers)
' "${version#-}"
    untestable=$((untestable + 1))
  else pass "protocole ${version#-} refusé par le serveur"; fi
done

echo "== 3. En-têtes de sécurité (référence : $headers_file)"
page="$(fetch_headers "$base/")"
route="$(fetch_headers "$base/alerts")"
asset_path="$(curl -sS "${curl_tls[@]}" "$base/" | grep -oE '/assets/[^"]+\.js' | head -n1)"
[ -n "$asset_path" ] && asset="$(fetch_headers "$base$asset_path")" || { fail "aucun fichier /assets/*.js trouvé dans la page"; asset=""; }
check "$(status_of "$page")" "200" "page : 200"
check "$(status_of "$route")" "200" "route de l'application /alerts : 200 (index.html)"
while IFS=$'\t' read -r name value; do
  for target in page route asset; do
    received="$(header_values "$name" "${!target}")"
    check "$received" "$value" "$target : $name"
  done
done < <(sed -nE 's/^[[:space:]]*add_header[[:space:]]+([A-Za-z0-9-]+)[[:space:]]+"([^"]*)"[[:space:]]+always;.*$/\1\t\2/p' "$headers_file")
check "$(header_values cache-control "$page")" "no-cache" "page : Cache-Control no-cache"
check "$(header_values cache-control "$asset")" "public, max-age=31536000, immutable" "asset : cache long"
# Un fichier /assets/ manquant ou mal routé renverrait index.html (text/html) : le navigateur, avec
# nosniff, refuserait alors d'exécuter le script et l'application resterait blanche.
case "$(header_values content-type "$asset")" in
  text/javascript*|application/javascript*) pass "asset : servi comme JavaScript" ;;
  *) fail "asset : type $(header_values content-type "$asset") (index.html servi à la place du script ?)" ;;
esac

echo "== 4. HSTS"
hsts="$(header_values strict-transport-security "$page")"
check "$(grep -c . <<<"$hsts")" "1" "un seul en-tête HSTS"
max_age="$(grep -oiE 'max-age=[0-9]+' <<<"$hsts" | cut -d= -f2)"
if [ -n "$max_age" ] && [ "$max_age" -ge 31536000 ]; then pass "max-age=$max_age (>= 1 an)"; else fail "max-age insuffisant ($max_age)"; fi
if grep -qi 'includeSubDomains' <<<"$hsts"; then pass "includeSubDomains"; else fail "includeSubDomains absent"; fi

echo "== 5. API derrière le proxy"
api="$(fetch_headers "$base/api/v1/health")"
check "$(status_of "$api")" "200" "/api/v1/health : 200"
check "$(header_values cache-control "$api")" "no-store" "API : Cache-Control no-store"
check "$(header_values strict-transport-security "$api" | grep -c .)" "1" "API : un seul en-tête HSTS"
server="$(header_values server "$page")"
if grep -qE '[0-9]' <<<"$server"; then fail "version du serveur exposée ($server)"; else pass "version du serveur masquée (${server:-absent})"; fi

echo "== 6. CSRF et Origin (POST /api/v1/auth/logout sans session : rien n'est modifié)"
post_logout() { curl -sS "${curl_tls[@]}" -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' "$@" --data '{}' "$base/api/v1/auth/logout"; }
post_logout_body() { curl -sS "${curl_tls[@]}" -X POST -H 'Content-Type: application/json' "$@" --data '{}' "$base/api/v1/auth/logout"; }
check "$(post_logout -H 'X-CSRF-Guard: 1')" "403" "sans Origin : 403"
check "$(post_logout -H 'Origin: https://attaquant.invalid' -H 'X-CSRF-Guard: 1')" "403" "Origin étrangère : 403"
check "$(post_logout -H "Origin: http://$host" -H 'X-CSRF-Guard: 1')" "403" "Origin en HTTP (schéma différent) : 403"
check "$(post_logout -H "Origin: $origin")" "403" "Origin exacte sans X-CSRF-Guard : 403"
rejected="$(post_logout_body -H 'Origin: https://attaquant.invalid' -H 'X-CSRF-Guard: 1')"
if grep -q 'CSRF_REJECTED' <<<"$rejected"; then pass "code d'erreur CSRF_REJECTED"; else fail "code d'erreur CSRF_REJECTED absent"; fi
accepted="$(post_logout_body -H "Origin: $origin" -H 'X-CSRF-Guard: 1')"
if grep -q 'UNAUTHENTICATED' <<<"$accepted"; then pass "Origin exacte + X-CSRF-Guard : contrôle CSRF franchi (401 UNAUTHENTICATED)"; else fail "Origin exacte + X-CSRF-Guard : réponse inattendue (${accepted:0:120}) — vérifier FRONTEND_ORIGIN"; fi

echo
[ "$untestable" -gt 0 ] && echo "ATTENTION : $untestable contrôle(s) TLS non testé(s) avec ce client openssl (voir ci-dessus)."
if [ "$failures" -eq 0 ]; then echo "RÉSULTAT : conforme."; exit 0; fi
echo "RÉSULTAT : $failures échec(s)."; exit 1
