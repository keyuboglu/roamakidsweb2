#!/bin/sh
# Approve or reject a family video (Kerem 3 Dec evening). Only "approve"d videos (status selected) whose consent names the
# website appear on roama.tech (/great-signal, /events). Usage: scripts/videos-review.sh [prod|staging] <id> approve|reject|withdraw
# The id is in the ad panel's "Aile videoları" table. The admin key is read from ~/.config/roama/signal-quest-<env>-admin-key.
set -eu
ENV="${1:-}"; ID="${2:-}"; ACTION="${3:-}"
case "$ENV" in
  prod) BASE="https://signalquest.roama.tech" ;;
  staging) BASE="https://roama-signal-quest-staging.keremeyubogluu.workers.dev" ;;
  *) echo "usage: $0 [prod|staging] <id> approve|reject|withdraw" >&2; exit 2 ;;
esac
case "$ACTION" in approve) STATUS=selected ;; reject) STATUS=rejected ;; withdraw) STATUS=withdrawn ;; *) echo "action: approve|reject|withdraw" >&2; exit 2 ;; esac
echo "$ID" | grep -Eq '^[A-Za-z0-9-]{1,64}$' || { echo "bad id" >&2; exit 2; }
KEYFILE="$HOME/.config/roama/signal-quest-$ENV-admin-key"
[ -r "$KEYFILE" ] || { echo "missing $KEYFILE" >&2; exit 1; }
{ printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- -X PATCH "$BASE/api/admin/videos?id=$ID&status=$STATUS"
echo
