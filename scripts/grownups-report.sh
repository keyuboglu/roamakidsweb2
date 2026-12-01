#!/bin/sh
# "ROAMA for grown-ups" waitlist count (Kerem 1 Dec): total, by country (TR = counted only, no email stored / other),
# per language, per source, marketing opt-ins, per UTC day. Counts only, no emails.
# Usage: scripts/grownups-report.sh [prod|staging]
# The admin key is read from ~/.config/roama/signal-quest-<env>-admin-key and never printed.
set -eu
ENV="${1:-prod}"
case "$ENV" in
  prod) BASE="https://signalquest.roama.tech" ;;
  staging) BASE="https://roama-signal-quest-staging.keremeyubogluu.workers.dev" ;;
  *) echo "usage: $0 [prod|staging]" >&2; exit 2 ;;
esac
KEYFILE="$HOME/.config/roama/signal-quest-$ENV-admin-key"
[ -r "$KEYFILE" ] || { echo "missing $KEYFILE" >&2; exit 1; }
{ printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- "$BASE/api/admin/grownups" \
  | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const r=JSON.parse(s);
      console.log(`grown-ups waitlist (${process.argv[1]}): ${r.total}`);
      console.log(`  by country:  TR ${r.country.TR} (counted only), other ${r.country.other}`);
      console.log(`  by language: ${Object.entries(r.lang).map(([k,v])=>`${k} ${v}`).join(", ")||"-"}`);
      console.log(`  by source:   ${Object.entries(r.src).map(([k,v])=>`${k} ${v}`).join(", ")||"-"}`);
      console.log(`  marketing opt-in: ${r.marketing}`);
      for(const d of r.days.slice(-7))console.log(`  ${d.day}  ${d.count}`);});' "$ENV"
