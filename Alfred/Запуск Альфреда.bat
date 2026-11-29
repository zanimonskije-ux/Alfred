@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONWARNINGS=ignore
set PYTHONIOENCODING=utf-8
py -W ignore alfred.py
pause
