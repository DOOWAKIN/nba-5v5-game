@echo off
setlocal
cd /d "%~dp0"
title WLK 5v5 LAN Server

set "NODE_EXE=node"
where node >nul 2>nul
if errorlevel 1 (
    if exist "C:\Program Files\nodejs\node.exe" (
        set "NODE_EXE=C:\Program Files\nodejs\node.exe"
    ) else (
        echo [ERROR] Node.js was not found on this computer.
        echo Please install Node.js LTS from https://nodejs.org/ first,
        echo then double-click this file again.
        echo.
        pause
        exit /b 1
    )
)

echo ==============================================================
echo   WLK 5v5 LAN Server starting ...
echo   Keep this window OPEN while playing online with friends.
echo   Close this window to stop the server.
echo ==============================================================
echo.

"%NODE_EXE%" "%~dp0mp-server.js"

echo.
echo ==============================================================
echo   The server process exited. Check any message above.
echo ==============================================================
pause
