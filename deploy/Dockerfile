# 6DS Control Center: production image (build context = project root)
#   docker compose -f deploy/docker-compose.yml up -d --build

# ---- 1. build the React frontend ------------------------------------------------------------
FROM node:22-alpine AS web
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---- 2. Python runtime ------------------------------------------------------------------------
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    SIXDS_ENV=production SIXDS_DATA_DIR=/data SIXDS_BACKUP_DIR=/backups
WORKDIR /app/backend
COPY backend/requirements.txt ./
# runtime packages only (pytest/httpx are for the test suite)
RUN grep -v -E '^(pytest|httpx)' requirements.txt > /tmp/req.txt && pip install --no-cache-dir -r /tmp/req.txt
COPY backend/app ./app
COPY --from=web /src/frontend/dist /app/frontend/dist

# the app runs as an unprivileged user (uid 10001); entrypoint.sh fixes folder ownership first, then drops to it.
# The database lives on the /data volume, backups on /backups.
RUN useradd --system --uid 10001 --user-group --home /nonexistent sixds && mkdir -p /data /backups && chown sixds:sixds /data /backups
COPY deploy/entrypoint.sh /usr/local/bin/sixds-entrypoint
RUN sed -i 's/\r$//' /usr/local/bin/sixds-entrypoint && chmod 755 /usr/local/bin/sixds-entrypoint
VOLUME ["/data", "/backups"]
ENTRYPOINT ["/usr/local/bin/sixds-entrypoint"]
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4).status == 200 else 1)"
# One worker: SQLite + the in-process live hub expect a single process. Port 8000 is only reachable
# inside the compose network; Caddy is the only thing published to the LAN (HTTPS).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*", "--workers", "1"]
