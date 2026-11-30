#!/bin/sh
# Daily "pledges per source" report (Kerem 30 Nov): UTC day x source x country, counts only.
# Usage: scripts/pledge-daily-report.sh [prod|staging] [prefix]   e.g.  scripts/pledge-daily-report.sh prod ad-
# Writes ~/Downloads/roama-pledges/pledges-<env>-<UTC date>[-<prefix>].csv and prints per-source totals.
# The admin key is read from ~/.config/roama/signal-quest-<env>-admin-key and never printed.
set -eu
ENV="${1:-prod}"; PREFIX="${2:-}"
case "$ENV" in
  prod) BASE="https://signalquest.roama.tech" ;;
  staging) BASE="https://roama-signal-quest-staging.keremeyubogluu.workers.dev" ;;
  *) echo "usage: $0 [prod|staging] [prefix]" >&2; exit 2 ;;
esac
KEYFILE="$HOME/.config/roama/signal-quest-$ENV-admin-key"
[ -r "$KEYFILE" ] || { echo "missing $KEYFILE" >&2; exit 1; }
OUT="$HOME/Downloads/roama-pledges"; mkdir -p "$OUT"
FILE="$OUT/pledges-$ENV-$(date -u +%Y-%m-%d)${PREFIX:+-$PREFIX}.csv"
{ printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- -o "$FILE" "$BASE/api/admin/pledges/daily?format=csv${PREFIX:+&prefix=$PREFIX}"
echo "saved $FILE"
echo "per source (all days):"
awk -F, 'NR>1{s[$2]+=$4; t+=$4} END{for(k in s) printf "  %-30s %d\n", k, s[k]; printf "  %-30s %d\n", "TOTAL", t}' "$FILE" | sort -k2 -nr
