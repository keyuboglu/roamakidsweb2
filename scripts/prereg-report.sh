#!/bin/sh
# Monthly event pre-registration, counts only (Kerem 3 Dec): per event code total, held (TR İYS / CA) and sendable,
# by role, by chosen country, by edge bucket (TR/CA/other), by source, by utm_source x utm_campaign, per UTC day (last 7).
# Numbers only, never emails.
# Usage: scripts/prereg-report.sh [prod|staging] [event]   e.g. scripts/prereg-report.sh staging great-hug-2027-01
# The admin key is read from ~/.config/roama/signal-quest-<env>-admin-key and never printed.
set -eu
ENV="${1:-prod}"
EVENT="${2:-}"
case "$ENV" in
  prod) BASE="https://signalquest.roama.tech" ;;
  staging) BASE="https://roama-signal-quest-staging.keremeyubogluu.workers.dev" ;;
  *) echo "usage: $0 [prod|staging] [event]" >&2; exit 2 ;;
esac
if [ -n "$EVENT" ] && ! printf '%s' "$EVENT" | grep -Eq '^[a-z0-9-]{1,48}$'; then echo "usage: $0 [prod|staging] [event]" >&2; exit 2; fi
KEYFILE="$HOME/.config/roama/signal-quest-$ENV-admin-key"
[ -r "$KEYFILE" ] || { echo "missing $KEYFILE" >&2; exit 1; }
{ printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- "$BASE/api/admin/prereg?format=json${EVENT:+&event=$EVENT}" \
  | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const r=JSON.parse(s);const n=(v)=>Number.isFinite(Number(v))?Number(v):0;
      const kv=(o)=>Object.entries(o||{}).map(([k,v])=>`${k} ${n(v)}`).join(", ")||"-";
      if(!(r.events||[]).length)console.log(`pre-registration (${process.argv[1]}): no entries`);
      for(const e of r.events||[]){
        console.log(`pre-registration ${e.event} (${process.argv[1]}): ${n(e.total)}`);
        console.log(`  held:        ${n(e.held)}${r.iysReady?" (IYS_READY=true)":""} · sendable ${n(e.sendable)}`);
        console.log(`  by role:     ${kv(e.role)}`);
        console.log(`  by country:  ${kv(e.country)}`);
        console.log(`  edge bucket: TR ${n(e.cfCountry&&e.cfCountry.TR)}, CA ${n(e.cfCountry&&e.cfCountry.CA)}, other ${n(e.cfCountry&&e.cfCountry.other)}`);
        console.log(`  by source:   ${kv(e.src)}`);
        console.log(`  by utm:      ${(e.utm||[]).map((u)=>`${u.utm_source}/${u.utm_campaign} ${n(u.count)}`).join(", ")||"-"}`);
        for(const d of (e.days||[]).slice(-7))console.log(`  ${d.day}  ${n(d.count)}`);
      }});' "$ENV"
