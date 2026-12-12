#!/bin/sh
# Keep pending acceptance cases out of the project's detected npm checks.
set -eu
cd "$(dirname "$0")/.."
out=work/p0/delivery-build
node_modules/.bin/tsc -p apps/server/tsconfig.json --outDir "$out"
exec node --test "$@" "$out/tests/acceptance/trusted-delivery.test.js"
