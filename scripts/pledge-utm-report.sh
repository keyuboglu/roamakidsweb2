#!/bin/sh
# UTM report (Kerem 2 Dec): pledges per utm_source x utm_campaign x country (UTC days summed), counts only.
# Usage: scripts/pledge-utm-report.sh [prod|staging] [from YYYY-MM-DD] [to YYYY-MM-DD]
#   e.g. scripts/pledge-utm-report.sh prod 2026-12-02
# Writes ~/Downloads/roama-pledges/pledges-utm-<env>-<UTC date>.csv (per day rows) and prints the totals.
# The admin key is read from ~/.config/roama/signal-quest-<env>-admin-key and never printed.
set -eu
ENV="${1:-prod}"; FROM="${2:-}"; TO="${3:-}"
case "$ENV" in
  prod) BASE="https://signalquest.roama.tech" ;;
  staging) BASE="https://roama-signal-quest-staging.keremeyubogluu.workers.dev" ;;
  *) echo "usage: $0 [prod|staging] [from] [to]" >&2; exit 2 ;;
esac
for d in "$FROM" "$TO"; do
  [ -z "$d" ] || echo "$d" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' || { echo "dates must be YYYY-MM-DD" >&2; exit 2; }
done
KEYFILE="$HOME/.config/roama/signal-quest-$ENV-admin-key"
[ -r "$KEYFILE" ] || { echo "missing $KEYFILE" >&2; exit 1; }
OUT="$HOME/Downloads/roama-pledges"; mkdir -p "$OUT"
FILE="$OUT/pledges-utm-$ENV-$(date -u +%Y-%m-%d).csv"
{ printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- -o "$FILE" "$BASE/api/admin/pledges/utm?format=csv${FROM:+&from=$FROM}${TO:+&to=$TO}"
echo "saved $FILE"
echo "range: ${FROM:-start} .. ${TO:-today}"
echo "totals by utm_source x utm_campaign x country:"
printf '  %-20s %-28s %-7s %s\n' utm_source utm_campaign country count
awk -F, 'NR>1{s[$2 FS $3 FS $4]+=$5} END{for(k in s){split(k,a,FS); printf "  %-20s %-28s %-7s %d\n", a[1], a[2], a[3], s[k]}}' "$FILE" | sort
echo "totals by utm_source x utm_campaign:"
awk -F, 'NR>1{s[$2 FS $3]+=$5} END{for(k in s){split(k,a,FS); printf "  %-20s %-28s %d\n", a[1], a[2], s[k]}}' "$FILE" | sort
awk -F, 'NR>1{t+=$5} END{printf "  %-49s %d\n", "TOTAL", t}' "$FILE"
