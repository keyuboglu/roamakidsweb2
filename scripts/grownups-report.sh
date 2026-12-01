#!/bin/sh
# Kept for the existing runbooks: the grown-ups waitlist count. Both lists: scripts/lists-report.sh [prod|staging] [all|grownups|events].
# Usage: scripts/grownups-report.sh [prod|staging]
exec "$(dirname "$0")/lists-report.sh" "${1:-prod}" grownups
