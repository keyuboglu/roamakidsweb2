#!/bin/sh
# Website email lists, counts only (Kerem 1 Dec): "ROAMA for grown-ups" waitlist and the "next event" list.
# Per list: total, by country (TR / other), held for İYS (TR, not sent until IYS_READY=true), sendable, counted only (older
# grown-ups TR rows without an email), per language, per source, marketing opt-ins (grown-ups), per UTC day (last 7).
# Numbers only, never emails.
# Usage: scripts/lists-report.sh [prod|staging] [all|grownups|events]
# The admin key is read from ~/.config/roama/signal-quest-<env>-admin-key and never printed.
set -eu
ENV="${1:-prod}"
WHICH="${2:-all}"
case "$ENV" in
  prod) BASE="https://signalquest.roama.tech" ;;
  staging) BASE="https://roama-signal-quest-staging.keremeyubogluu.workers.dev" ;;
  *) echo "usage: $0 [prod|staging] [all|grownups|events]" >&2; exit 2 ;;
esac
case "$WHICH" in
  all) LISTS="grownups events" ;;
  grownups|events) LISTS="$WHICH" ;;
  *) echo "usage: $0 [prod|staging] [all|grownups|events]" >&2; exit 2 ;;
esac
KEYFILE="$HOME/.config/roama/signal-quest-$ENV-admin-key"
[ -r "$KEYFILE" ] || { echo "missing $KEYFILE" >&2; exit 1; }
for LIST in $LISTS; do
  { printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- "$BASE/api/admin/$( [ "$LIST" = events ] && echo lists/events || echo "$LIST" )" \
    | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const r=JSON.parse(s);const n=(v)=>Number.isFinite(v)?v:0;
        const name={grownups:"grown-ups waitlist",events:"next-event list"}[process.argv[1]];
        console.log(`${name} (${process.argv[2]}): ${n(r.total)}`);
        console.log(`  by country:  TR ${n(r.country&&r.country.TR)}, CA ${n(r.country&&r.country.CA)}, other ${n(r.country&&r.country.other)}`);
        console.log(`  held (İYS):  ${n(r.held)}${r.iysReady?" (IYS_READY=true)":""} · sendable ${n(r.sendable)} · counted only ${n(r.countedOnly)}`);
        console.log(`  by language: ${Object.entries(r.lang||{}).map(([k,v])=>`${k} ${v}`).join(", ")||"-"}`);
        console.log(`  by source:   ${Object.entries(r.src||{}).map(([k,v])=>`${k} ${v}`).join(", ")||"-"}`);
        if(r.marketing!==undefined)console.log(`  marketing opt-in: ${n(r.marketing)}`);
        for(const d of (r.days||[]).slice(-7))console.log(`  ${d.day}  ${n(d.count)}`);});' "$LIST" "$ENV"
done
