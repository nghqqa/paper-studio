#!/bin/sh
# Paper Studio container entrypoint: prepare persistent data directories.
set -e
PROJECTS="${PAPER_STUDIO_PROJECTS_DIR:-${PATENT_PROJECTS_DIR:-/data/projects}}"
mkdir -p "$PROJECTS" /data/.cache
if [ -d /usr/local/share/fonts/custom ] && command -v fc-cache >/dev/null 2>&1; then
  if find /usr/local/share/fonts/custom -maxdepth 3 -type f \( -iname '*.ttf' -o -iname '*.otf' -o -iname '*.ttc' \) 2>/dev/null | grep -q .; then
    fc-cache -f /usr/local/share/fonts/custom >/dev/null 2>&1 || true
    echo "[paper-studio] custom fonts indexed from /usr/local/share/fonts/custom"
  fi
fi
echo "[paper-studio] data dir ready: $PROJECTS"
exec "$@"
