#!/usr/bin/env bash
# One-command start: installs Python deps and serves the app + API on http://localhost:8000
cd "$(dirname "$0")/backend" && pip install -q -r requirements.txt && python3 -m uvicorn app.main:app --host 127.0.0.1 --port 8000
