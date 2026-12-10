#!/usr/bin/env bash
# End-to-end test of the built image, without ever contacting Epic.
# Usage: bash scripts/smoke-test.sh [image]
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows must not rewrite container paths
cd "$(dirname "$0")/.."

IMAGE=${1:-ghcr.io/hoesaek/epic-games-claimer:latest}
NAME=epic-claimer-smoke
VOLUME=epic-claimer-smoke-data
PASSWORD=smoketest
WEB=http://127.0.0.1:18080
VNC=http://127.0.0.1:16080
# One hour ago, so that no scheduled run starts during the test.
CHECK_TIME="$(((10#$(date -u +%H) + 23) % 24)):00"

step() { echo "--- $*"; }
cleanup() {
    docker rm -f "$NAME" >/dev/null 2>&1 || true
    docker volume rm "$VOLUME" >/dev/null 2>&1 || true
}
finish() {
    status=$?
    [ "$status" -eq 0 ] || docker logs "$NAME" || true
    cleanup
    exit "$status"
}
trap finish EXIT
cleanup

wait_ready() {
    for _ in $(seq 60); do
        curl -fs "$WEB/api/health" >/dev/null && return 0
        sleep 1
    done
    echo "Le tableau de bord ne répond pas." >&2
    return 1
}
in_container() { docker exec -u node -e HOME=/home/node "$NAME" "$@"; }
http_code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

step "Démarrage"
docker run -d --name "$NAME" --security-opt no-new-privileges:true \
    -e RUN_ON_START=0 -e CHECK_TIMES="$CHECK_TIME" -e TZ=UTC \
    -e VNC_PASSWORD="$PASSWORD" -e DASHBOARD_PASSWORD="$PASSWORD" \
    -p 127.0.0.1:18080:8080 -p 127.0.0.1:16080:6080 \
    -v "$VOLUME":/data "$IMAGE" >/dev/null
wait_ready

step "Tableau de bord protégé et noVNC servi"
[ "$(http_code "$WEB/")" = 401 ]
[ "$(http_code -u "x:$PASSWORD" "$WEB/")" = 200 ]
[ "$(http_code "$VNC/vnc.html")" = 200 ]

step "Serveur VNC actif sur l'écran virtuel"
in_container node -e "require('net').connect(5900,'127.0.0.1').once('data',d=>process.exit(String(d).startsWith('RFB')?0:1)).on('error',()=>process.exit(1))"

step "L'application ne tourne pas en root"
# Looked up by command line: Node 24 renames its main thread, so /proc/*/comm is not "node".
docker exec "$NAME" sh -c '
for p in /proc/[0-9]*; do
    case "$(tr "\0" " " < "$p/cmdline" 2>/dev/null)" in
        "node index.js "*)
            uid=$(sed -n "s/^Uid:[[:space:]]*\([0-9]*\).*/\1/p" "$p/status")
            echo "uid=$uid"
            [ "$uid" = 1000 ]
            exit ;;
    esac
done
echo "processus node introuvable"
exit 1'

step "Tests, avec le Chromium de l'image sur l'écran virtuel"
docker cp app/test "$NAME":/app/test
in_container env CHROMIUM_PATH=/usr/bin/chromium HEADED=1 node --test

step "La session survit à un redémarrage"
cat_session='
import { openBrowser } from "/app/claimer.js";
import { openStore } from "/app/store.js";
const cfg = { chromiumPath: "/usr/bin/chromium", profileDir: "/data/smoke-profile", pageTimeout: 30000 };
const store = await openStore("/data/smoke");
const context = await openBrowser(cfg, await store.loadCookies());
const cookie = (name, extra) => ({ name, value: "1", domain: ".example.com", path: "/", ...extra });
if (process.argv[1] === "write") {
    await context.addCookies([cookie("persistent", { expires: Math.floor(Date.now() / 1000) + 3600 }), cookie("session")]);
    await store.saveCookies(await context.cookies());
}
const names = (await context.cookies()).map((c) => c.name);
await context.close();
if (!names.includes("persistent") || !names.includes("session")) throw new Error("cookies perdus : " + names);
'
in_container node --input-type=module -e "$cat_session" write
docker restart "$NAME" >/dev/null
wait_ready
in_container node --input-type=module -e "$cat_session" read

step "Arrêt propre"
docker stop -t 20 "$NAME" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$NAME")" = 0 ]

step "OK : $IMAGE ($(docker image inspect -f '{{.Os}}/{{.Architecture}}' "$IMAGE"))"
