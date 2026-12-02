#!/bin/bash
set -euo pipefail
package=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$package/../.." && pwd)
cli="$root/apps/server/dist/cli/baton.js"
[[ -f "$cli" ]] || { echo "Run npm run build in the Baton workspace first." >&2; exit 1; }
node=$(node -p 'process.execPath')
# Capture the same canonical directory as the CLI, including linked worktrees.
state=$("$node" --input-type=module - "$root" "$@" <<'JS'
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
const [root, explicit] = process.argv.slice(2);
const { resolveState } = await import(pathToFileURL(join(root, 'apps/server/dist/cli/state.js')));
const state = resolveState(explicit);
if (!state.ok) throw new Error(state.reason);
console.log(state.dir);
JS
)
build="$root/work/p7/macos"
swift build --package-path "$package" --scratch-path "$build" -c release
products=$(swift build --package-path "$package" --scratch-path "$build" -c release --show-bin-path)
app="$build/Baton.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Library/LaunchAgents"
cp "$products/BatonMenu" "$contents/MacOS/BatonMenu"
"$products/BatonConfig" "$node" "$cli" "$root" "$state" > "$contents/Library/LaunchAgents/dev.baton.service.plist"
plist="$contents/Info.plist"
id=$(echo -n "$state" | shasum -a 256 | cut -c1-12)
plutil -create xml1 "$plist"
plutil -insert CFBundleIdentifier -string "dev.baton.menu.s$id" "$plist"
plutil -insert CFBundleExecutable -string BatonMenu "$plist"
plutil -insert CFBundlePackageType -string APPL "$plist"
plutil -insert CFBundleName -string Baton "$plist"
plutil -insert CFBundleVersion -string 1 "$plist"
plutil -insert LSMinimumSystemVersion -string 13.0 "$plist"
plutil -insert LSUIElement -bool YES "$plist"
plutil -insert BatonStateDirectory -string "$state" "$plist"
codesign --force --sign - "$app"
echo "$app"
