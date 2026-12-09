#!/usr/bin/env bash
# Rebuilds public/demo: a read-only snapshot of the HNMO admin panel (sample data) for hosts to look around.
# Needs a demo HNMO server whose admin panel answers on http://127.0.0.1:18095, for example from an HNMO checkout:
#   cd server/src/Startup && HNMO_PORT_OFFSET=3000 HNMO_DEVELOPER_HUB=off ASPNETCORE_URLS=http://127.0.0.1:18095 \
#     dotnet run -c Release -- -demo -autostart -resolveIP:loopback
# and Chrome installed (playwright-core uses channel "chrome"): npm i playwright-core in this folder.
# Pictures are part of the snapshot (owner allowed images for the demo, 9 Dec 2026).
set -euo pipefail
cd "$(dirname "$0")"
out=../../public/demo
rm -rf "$out" && mkdir -p "$out"
node snap.mjs "$out" vi
node snap.mjs "$out" en
node abscss.mjs "$out"
pages=$(node -e "const s=require('fs').readFileSync('snap.mjs','utf8');const m=s.match(/const PAGES = (\[[\s\S]*?\]);/);console.log(JSON.stringify(eval(m[1])))")
sed "s#__PAGES__#$pages#" demo-overlay.js > "$out/demo-overlay.js"
cp demo-overlay.css "$out/"
# Pictures are kept (owner, 9 Dec 2026).
node --check "$out/demo-overlay.js"
if grep -rlE '[A-Za-z]:\[^<"]*\(Users|WorkSpace)' "$out"; then echo "A local path is in the snapshot" >&2; exit 1; fi
