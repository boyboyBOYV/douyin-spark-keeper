@echo off
where node >nul 2>&1 || set "PATH=C:\Program Files\nodejs;%PATH%"
d /d "%~dp0"
node send-spark.js --show
pause
