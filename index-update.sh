#!/usr/bin/env bash
set -euo pipefail

# 1. CodeGraph first (two-part check: directory + non-empty SQLite DB)
if command -v codegraph >/dev/null 2>&1; then
  if [ -d .codegraph ] && [ -s .codegraph/codegraph.db ]; then
    codegraph sync
  elif [ -d .codegraph ]; then
    codegraph index
  else
    codegraph init
    codegraph index
  fi
else
  echo "Warning: 'codegraph' binary not found; skipping CodeGraph indexing." >&2
fi

# 2. Repomix second (configured via repomix.config.json -> .codegraph/repomix-output.md)
if command -v repomix >/dev/null 2>&1; then
  repomix
else
  echo "Warning: 'repomix' binary not found; skipping Repomix snapshot." >&2
fi
