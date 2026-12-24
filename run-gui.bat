@echo off
where node >nul 2>&1 || set "PATH=C:\Program Files\nodejs;%PATH%"
d /d "%~dp0"
title 抖音续火花控制台
echo ========================================
echo   抖音续火花控制台启动中...
echo   浏览器将自动打开
echo   关闭此窗口即停止服务
echo ========================================
echo.
node app.js
pause
