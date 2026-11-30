@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONWARNINGS=ignore
set PYTHONIOENCODING=utf-8

echo Запуск веб-панели управления Альфреда (порт 3000)...
if exist "..\web-panel\package.json" (
    start "Alfred Web-Panel" /min cmd /c "cd /d ..\web-panel && npm run dev"
)

echo Запуск голосового ядра и 3D-HUD Альфреда (порт 8000)...
py -W ignore alfred.py
pause
