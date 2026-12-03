#!/bin/sh
# Ad measurement panel (Kerem 3 Dec): one local HTML page with The Great Signal pledge counts by link source (src=),
# utm_source x utm_campaign, country and day. Aggregate counts only (no person, no IP); the data comes from the two
# admin-only endpoints (/api/admin/pledges/daily and /api/admin/pledges/utm). Since 3 Dec also the monthly event
# pre-registration (/api/admin/prereg?format=json): one section per event code (total, role, src, utm, country), the reminder
# tap counts (/api/admin/taps?format=json: event x kind x lang) and the family video links (/api/admin/videos?format=json:
# link, country, name, date, status; the JSON has no emails and none are written to the page). The admin key is read from
# ~/.config/roama/signal-quest-<env>-admin-key and never printed. Nothing is sent anywhere else.
# Usage: scripts/ads-report.sh [prod|staging]   -> writes ~/Downloads/roama-pledges/reklam-paneli-<env>.html and opens it.
set -eu
ENV="${1:-prod}"
case "$ENV" in
  prod) BASE="https://signalquest.roama.tech" ;;
  staging) BASE="https://roama-signal-quest-staging.keremeyubogluu.workers.dev" ;;
  *) echo "usage: $0 [prod|staging]" >&2; exit 2 ;;
esac
KEYFILE="$HOME/.config/roama/signal-quest-$ENV-admin-key"
[ -r "$KEYFILE" ] || { echo "missing $KEYFILE" >&2; exit 1; }
OUT="$HOME/Downloads/roama-pledges"; mkdir -p "$OUT"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fetch() { { printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- -o "$2" "$BASE$1"; }
fetch "/api/admin/pledges/daily?format=csv" "$TMP/src.csv"
fetch "/api/admin/pledges/utm?format=csv" "$TMP/utm.csv"
# Pre-registration counts; before migration 0010 the endpoint answers 503 and the panel just shows no events.
fetch "/api/admin/prereg?format=json" "$TMP/prereg.json" || echo '{"events":[]}' > "$TMP/prereg.json"
# Reminder taps and family videos; before migration 0011 both answer 503 and the panel shows empty tables.
fetch "/api/admin/taps?format=json" "$TMP/taps.json" || echo '{"rows":[]}' > "$TMP/taps.json"
fetch "/api/admin/videos?format=json" "$TMP/videos.json" || echo '{"videos":[]}' > "$TMP/videos.json"
PAGE="$OUT/reklam-paneli-$ENV.html"
node "$(dirname "$0")/ads-report-html.cjs" "$TMP/src.csv" "$TMP/utm.csv" "$ENV" "$TMP/prereg.json" "$TMP/taps.json" "$TMP/videos.json" > "$PAGE"
echo "saved $PAGE"
[ "${NO_OPEN:-}" = 1 ] || { [ "$(uname)" = Darwin ] && open "$PAGE"; } || true
