@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONWARNINGS=ignore
set PYTHONIOENCODING=utf-8
set NEXT_TELEMETRY_DISABLED=1

if exist "..\web-panel\package.json" (
    start "Alfred Web-Panel" /min cmd /c "cd /d ..\web-panel && npx next dev -p 3000"
    timeout /t 3 /nobreak >nul
    start "Alfred Local Agent" /min cmd /c "cd /d ..\web-panel && node public\alfred-agent.mjs --url http://127.0.0.1:3000 --token alf_74cc6d1467df676b52757abd3f4611905233f875cf85b81c"
)

py -W ignore alfred.py
pause
