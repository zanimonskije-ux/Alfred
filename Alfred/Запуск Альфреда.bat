@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONWARNINGS=ignore
set PYTHONIOENCODING=utf-8
set NEXT_TELEMETRY_DISABLED=1

rem Токен агента больше не хранится в репозитории: положи его в файл agent_token.txt рядом с этим .bat
rem (файл в .gitignore). Старый токен из истории git считай скомпрометированным — перевыпусти в панели.
if exist "agent_token.txt" set /p ALFRED_TOKEN=<agent_token.txt

if exist "..\web-panel\package.json" (
    start "Alfred Web-Panel" /min cmd /c "cd /d ..\web-panel && npx next dev -p 3000"
    timeout /t 3 /nobreak >nul
    if defined ALFRED_TOKEN (
        start "Alfred Local Agent" /min cmd /c "cd /d ..\web-panel && node public\alfred-agent.mjs --url http://127.0.0.1:3000"
    ) else (
        echo [!] agent_token.txt не найден - локальный агент не запущен
    )
)

rem Альфред на рабочем столе (прозрачное окно). Убери строку ниже, если запускать оверлей нужно вручную из HUD.
if exist "overlay\package.json" (
    start "Alfred Overlay" /min cmd /c "timeout /t 12 /nobreak >nul && cd /d overlay && (if not exist node_modules npm install --no-audit --no-fund) && npm start"
)

py -W ignore alfred.py
pause
