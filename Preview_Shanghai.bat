@echo off
setlocal
set "SH_CANDIDATE_PY=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if exist "%SH_CANDIDATE_PY%" (
  "%SH_CANDIDATE_PY%" "%~dp0preview.py"
  exit /b
)
where py.exe >nul 2>&1
if not errorlevel 1 (
  py -3 "%~dp0preview.py"
  exit /b
)
where python.exe >nul 2>&1
if not errorlevel 1 (
  python "%~dp0preview.py"
  exit /b
)
echo Install Python 3 or serve this directory with any static HTTP server.
pause
