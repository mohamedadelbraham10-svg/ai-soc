# Mission DEPLOY-01 — image Render du backend AI-SOC : API Express et service ML FastAPI dans un
# seul conteneur, pour que le service ML reste sur 127.0.0.1 (jamais exposé sur le réseau).
# Le frontend est servi à part par Vercel. Procédure : deploy/render/README.md.

# --- Étape 1 : compilation de l'API Express -------------------------------------------------
FROM node:24-bookworm-slim AS backend-build
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build && npm prune --omit=dev

# --- Étape 2 : image d'exécution (Python + Node) -------------------------------------------
FROM python:3.14-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    NODE_ENV=production

# Node repris de l'image officielle (même Debian bookworm : modules natifs comme argon2 compatibles).
COPY --from=backend-build /usr/local/bin/node /usr/local/bin/node

WORKDIR /app
COPY deploy/render/requirements.txt /app/deploy/render/requirements.txt
RUN pip install --no-cache-dir -r /app/deploy/render/requirements.txt

# Service ML : le code et le modèle gardent leur place relative (api.py lit ../../models).
COPY services/ml-api/src /app/services/ml-api/src
COPY services/ml-api/models /app/services/ml-api/models

COPY --from=backend-build /app/backend/package.json /app/backend/package.json
COPY --from=backend-build /app/backend/node_modules /app/backend/node_modules
COPY --from=backend-build /app/backend/dist /app/backend/dist

COPY deploy/render/start.sh /app/start.sh
RUN sed -i 's/\r$//' /app/start.sh && chmod 0755 /app/start.sh \
    && useradd --system --uid 10001 --home-dir /app aisoc
USER aisoc

EXPOSE 10000
CMD ["/app/start.sh"]
