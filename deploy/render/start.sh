#!/usr/bin/env bash
# Mission DEPLOY-01 — démarrage du conteneur Render : deux processus dans le même conteneur.
#  - FastAPI (service ML) sur 127.0.0.1:8000 uniquement : jamais exposé, comme en local ;
#  - Express sur 0.0.0.0:$PORT (port fourni par Render), derrière le proxy HTTPS de Render.
# Si l'un des deux s'arrête, l'autre est arrêté aussi : Render redémarre alors le conteneur.
set -euo pipefail

cd /app/services/ml-api
python -m uvicorn ai_soc_ml.api:app --app-dir src --host 127.0.0.1 --port 8000 --workers 1 --no-server-header &
ml_pid=$!

cd /app/backend
node dist/server.js &
api_pid=$!

stop() {
  kill -TERM "$api_pid" "$ml_pid" 2>/dev/null || true
}
trap stop TERM INT

set +e
wait -n "$api_pid" "$ml_pid"
status=$?
stop
wait
exit "$status"
