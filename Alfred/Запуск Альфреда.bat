@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONWARNINGS=ignore
set PYTHONIOENCODING=utf-8
set NEXT_TELEMETRY_DISABLED=1

set OLLAMA_FLASH_ATTENTION=1
set OLLAMA_KV_CACHE_TYPE=q8_0
set OLLAMA_KEEP_ALIVE=60m
set OLLAMA_NUM_PARALLEL=1
set OLLAMA_MAX_LOADED_MODELS=1
set ALFRED_TTS_THREADS=4

curl -s -m 2 http://127.0.0.1:11434/api/tags >nul 2>&1
if errorlevel 1 (
    start "Ollama" /min ollama serve
    timeout /t 3 /nobreak >nul
)
ollama list 2>nul | findstr /i "qwen2.5:3b" >nul
if errorlevel 1 (
    echo Скачиваю быструю модель qwen2.5:3b ^(один раз, около 2 ГБ^)...
    ollama pull qwen2.5:3b
)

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