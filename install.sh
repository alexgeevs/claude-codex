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
stock_package=$(node <<'JS'
const {dirname, resolve} = require('node:path');
const npmCodex = resolve(dirname(process.execPath), '../lib/node_modules/@openai/codex');
const triples = {x64: 'x86_64-unknown-linux-musl', arm64: 'aarch64-unknown-linux-musl'};
const triple = triples[process.arch];
if (process.platform === 'linux' && triple) {
  let vendor = resolve(npmCodex, 'vendor');
  try {
    const platformPackage = require.resolve(`@openai/codex-linux-${process.arch}/package.json`, {paths: [npmCodex]});
    vendor = resolve(dirname(platformPackage), 'vendor');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
  console.log(resolve(vendor, triple));
}
JS
)
host=bin/codex-code-mode-host
if [[ ! -x "$host" ]]; then
  # Reuse the helper from the same release when installing an existing CLI build.
  if [[ -n "$stock_package" && -x "$stock_package/bin/codex-code-mode-host" && -f "$stock_package/codex-package.json" ]] &&
     [[ $(bin/codex --version) == "codex-cli $(node -p 'require(process.argv[1]).version' "$stock_package/codex-package.json")" ]]; then
    host="$stock_package/bin/codex-code-mode-host"
  else
    ./build.sh
  fi
fi
npm ci --prefix bridge --ignore-scripts --omit=optional --legacy-peer-deps --no-audit --no-fund
node --test bridge/*.test.mjs
bridge/codex.mjs --version
mkdir -p "$HOME/.local/bin" "$dest/bin" "$dest/bridge"
staging=$(mktemp -d "$dest/.install.XXXXXXXX")
trap 'rm -rf -- "$staging"' EXIT
install -m 700 bin/codex "$host" "$staging/"
if [[ -n "$stock_package" && -x "$stock_package/codex-path/rg" ]]; then
  install -m 700 "$stock_package/codex-path/rg" "$staging/rg"
fi
cp -R bridge/node_modules "$dest/bridge/node_modules.new"
cp bridge/*.mjs bridge/model.json bridge/package*.json "$dest/bridge/"
chmod 700 "$dest/bridge/codex.mjs"
if [[ -x "$staging/rg" ]]; then
  mkdir -p "$dest/codex-path"
  mv -f "$staging/rg" "$dest/codex-path/rg"
fi
mv -f "$staging/codex-code-mode-host" "$dest/bin/codex-code-mode-host"
mv -f "$staging/codex" "$dest/bin/codex"
if [[ -d "$dest/bridge/node_modules" ]]; then
  mv "$dest/bridge/node_modules" "$dest/bridge/node_modules.old"
fi
mv "$dest/bridge/node_modules.new" "$dest/bridge/node_modules"
rm -rf "$dest/bridge/node_modules.old"
ln -sfn "$dest/bridge/codex.mjs" "$link"
"$link" --version
