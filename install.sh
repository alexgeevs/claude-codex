#!/usr/bin/env bash
# Keep the npm installation and the local quota hook separate from the installed files.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
dest="$HOME/.local/share/codex-claude"
link="$HOME/.local/bin/codex"
if [[ -e "$link" || -L "$link" ]] && [[ $(readlink "$link" || true) != "$dest/bridge/codex.mjs" ]]; then
  echo "Refusing to replace an unrelated $link" >&2
  exit 1
fi
test -x "$HOME/.local/bin/claude" || { echo 'Claude Code is required in ~/.local/bin' >&2; exit 1; }
test -x bin/codex || ./build.sh
npm ci --prefix bridge --ignore-scripts --omit=optional --legacy-peer-deps --no-audit --no-fund
node --test bridge/*.test.mjs
bridge/codex.mjs --version
mkdir -p "$HOME/.local/bin" "$dest/bin" "$dest/bridge"
install -m 700 bin/codex "$dest/bin/codex.new"
cp -R bridge/node_modules "$dest/bridge/node_modules.new"
cp bridge/*.mjs bridge/model.json bridge/package*.json "$dest/bridge/"
chmod 700 "$dest/bridge/codex.mjs"
mv -f "$dest/bin/codex.new" "$dest/bin/codex"
if [[ -d "$dest/bridge/node_modules" ]]; then
  mv "$dest/bridge/node_modules" "$dest/bridge/node_modules.old"
fi
mv "$dest/bridge/node_modules.new" "$dest/bridge/node_modules"
rm -rf "$dest/bridge/node_modules.old"
ln -sfn "$dest/bridge/codex.mjs" "$link"
"$link" --version
