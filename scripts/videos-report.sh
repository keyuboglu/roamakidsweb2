#!/bin/sh
# Family video links (Kerem 3 Dec): one line per submission (date, status, country, name, link, id) plus counts by status.
# From /api/admin/videos?format=json, which carries no emails; nothing here prints an email. To withdraw a video use
# DELETE /api/admin/videos?id=<id> (or ?email=<addr>); to mark it use PATCH /api/admin/videos?id=<id>&status=selected|rejected|withdrawn|new.
# Usage: scripts/videos-report.sh [prod|staging]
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
{ printf 'X-Admin-Key: '; tr -d '\n' < "$KEYFILE"; printf '\n'; } | curl -sf -H @- "$BASE/api/admin/videos?format=json" \
  | node -e 'let s="";process.stdin.on("data",(d)=>s+=d).on("end",()=>{const r=JSON.parse(s);const n=(v)=>Number.isFinite(Number(v))?Number(v):0;
      const clean=(v)=>String(v==null?"":v).replace(/[\u0000-\u001f\u007f-\u009f]/g," ");
      console.log(`family videos (${process.argv[1]}): ${n(r.total)} · ${Object.entries(r.status||{}).map(([k,v])=>`${k} ${n(v)}`).join(", ")||"-"}`);
      for(const v of r.videos||[])console.log(`  ${clean(v.created)}  ${clean(v.status).padEnd(9)} ${clean(v.country).padEnd(4)} ${clean(v.name||"-")}  ${clean(v.url)}  id=${clean(v.id)}`);
    });' "$ENV"
