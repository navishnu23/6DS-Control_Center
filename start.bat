@echo off
cd /d "%~dp0backend"
rem Pick a Python that really runs (the Microsoft Store "python" placeholder does not).
set "PY="
if exist "%LOCALAPPDATA%\Programs\Python\Python312\python.exe" set "PY=%LOCALAPPDATA%\Programs\Python\Python312\python.exe"
if not defined PY (
  python -c "import sys" >nul 2>nul && set "PY=python"
)
if not defined PY (
  echo Python 3.12 was not found. Install it from python.org, then run this again.
  pause
  exit /b 1
)
"%PY%" -m pip install -q -r requirements.txt
rem Bound to localhost only. For a shared server use the HTTPS set-up in DEPLOYMENT.md instead.
"%PY%" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
