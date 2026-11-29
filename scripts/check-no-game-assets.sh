#!/usr/bin/env bash
# Fails if the repository tracks game files or other large binaries that look extracted from an MxO install.
# The browser client (web/) reads the player's own install at runtime; nothing from an install is ever committed.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

bad=$(git ls-files | grep -iE '\.(pkb|ltb|lta|txa|prop|eprf|sid|sidi|metr|mla|moa|mga|ska|ana|fxb|uia|ffa|rez|rezmap|slod|ilb|iprf|rsa|nav)$' || true)
if [ -n "$bad" ]; then
  echo "Game file types are tracked (never commit anything from an install):"
  echo "$bad"
  exit 1
fi

# web/ holds code and docs only: anything over 1 MB there is almost certainly data, not source.
big=$(git ls-files -z web | xargs -0 -r stat -c '%s %n' | awk '$1 > 1048576 {print}')
if [ -n "$big" ]; then
  echo "Files over 1 MB under web/ (game data or build output?):"
  echo "$big"
  exit 1
fi
echo "No game assets tracked."
