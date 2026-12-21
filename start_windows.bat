@echo off
title Solara — Local Solar Inverter Monitor (Read-Only)
cd /d "%~dp0backend"

:loop
echo [%date% %time%] Starting Solar Monitor server...
python server.py
echo [%date% %time%] Server exited (code %errorlevel%). Restarting in 5s... (Ctrl+C to quit)
timeout /t 5 /nobreak >nul
goto loop
