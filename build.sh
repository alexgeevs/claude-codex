#!/usr/bin/env bash
# Build only in a fresh working directory. A newer upstream release is a deliberate port.
set -euo pipefail
cd "$(dirname "$0")"
release=0.177.4
mkdir -p work bin
src="$PWD/work/codex-rust-v$release"
if [[ ! -d "$src" ]]; then
  archive="work/codex-$release.tar.gz"
  curl -fLsS "https://codeload.github.com/openai/codex/tar.gz/refs/tags/rust-v$release" -o "$archive"
  echo "d1e67f0f56911a1760bb3364e0e9b290cde570f2381974200a58d15c41656549  $archive" | sha256sum -c -
  tar -xzf "$archive" -C work
fi
# Isolate patch paths from the parent repository.
[[ -d "$src/.git" ]] || git -C "$src" init -q
if git -C "$src" apply --check --reverse "$PWD/codex.patch" 2>/dev/null; then
  echo "Patch already present"
else
  git -C "$src" apply --check "$PWD/codex.patch"
  git -C "$src" apply "$PWD/codex.patch"
fi
(
  cd "$src/codex-rs"
  # The release archive ships a lockfile with 0.0.0 for the workspace packages.
  # Cargo reconciles those entries with the tagged workspace version.
  CARGO_INCREMENTAL=0 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_DEV_STRIP=symbols \
    cargo +1.99.1 build --jobs "${CARGO_BUILD_JOBS:-4}" \
      -p codex-cli --bin codex -p codex-code-mode-host --bin codex-code-mode-host
)
staging=$(mktemp -d bin/.build.XXXXXXXX)
trap 'rm -rf -- "$staging"' EXIT
install -m 700 "$src/codex-rs/target/debug/"{codex,codex-code-mode-host} "$staging/"
mv -f "$staging/codex-code-mode-host" bin/codex-code-mode-host
mv -f "$staging/codex" bin/codex
