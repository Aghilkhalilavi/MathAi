@echo off
cd /d "%~dp0"
set PORT=4198
set CONSOLE_HOST=0.0.0.0
node server.js
