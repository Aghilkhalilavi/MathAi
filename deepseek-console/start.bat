@echo off
cd /d "%~dp0"
echo DeepSeek Console: http://127.0.0.1:4100
start "" http://127.0.0.1:4100
node server.js
pause
