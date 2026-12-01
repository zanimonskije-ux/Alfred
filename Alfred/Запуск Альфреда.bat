@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONWARNINGS=ignore
set PYTHONIOENCODING=utf-8
set NEXT_TELEMETRY_DISABLED=1

if exist "..\web-panel\package.json" (
    start "Alfred Web-Panel" /min cmd /c "cd /d ..\web-panel && npx next dev -p 3000"
    timeout /t 3 /nobreak >nul
    if exist "agent_token.txt" (
        set /p AGENT_TOKEN=<agent_token.txt
        call start "Alfred Local Agent" /min cmd /c "cd /d ..\web-panel && node public\alfred-agent.mjs --url http://127.0.0.1:3000 --token %%AGENT_TOKEN%%"
    )
)

py -W ignore alfred.py
pause