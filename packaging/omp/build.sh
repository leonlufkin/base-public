#!/usr/bin/env bash
# Build the pinned paging-enabled OMP binary in a disposable checkout, not against live provider state.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
target=${1:?usage: build.sh darwin-arm64\|linux-x64 OUTPUT}
out=${2:?missing output path}
rev=1260b67459232c47a4bfacc979d95c929f6e3525
case "$target" in
  darwin-arm64) integrity='QpaBjRkQraqoFL1sFq2IXMlmbJkr9xOKbU2accKodCaPG54UDlHx/Y3G6I6RiTPRc3MN5pIxvP49jdgtxBk+1Q==' ;;
  linux-x64) integrity='Rhp6e7j9IAnZkJpwG4EztaY7ooG/C7GhuoUCOudLSXvOUJnCZl8qEnly7yU1U9QyJTlN0WlRTBzCdCbB66xo6A==' ;;
  *) echo "unsupported target: $target" >&2; exit 2 ;;
esac
[[ $(bun --version) == 1.4.5 ]] || { echo 'build requires Bun 1.4.5 on PATH' >&2; exit 1; }
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
git clone --quiet --depth 1 --branch v19.5.1 https://github.com/can1357/oh-my-pi.git "$work/source"
[[ $(git -C "$work/source" rev-parse HEAD) == "$rev" ]]
git -C "$work/source" apply "$here/history.patch"
(
  cd "$work"; pkg=$(npm pack --silent --ignore-scripts "@oh-my-pi/pi-natives-$target@19.5.1")
  [[ $(openssl dgst -sha512 -binary "$pkg" | openssl base64 -A) == "$integrity" ]]
  tar -xzf "$pkg"; cp package/*.node source/packages/natives/native/
  cd source; bun install --frozen-lockfile
  bun scripts/ci-release-build-binaries.ts --targets "$target"
)
install -m 755 "$work/source/packages/coding-agent/binaries/omp-$target" "$out"
