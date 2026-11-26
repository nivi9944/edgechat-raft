@echo off
REM ---------------------------------------------------------------
REM  Raft setup for Windows
REM  1. installs Ollama if it is missing (via winget)
REM  2. lets the Raft website talk to your local Ollama (OLLAMA_ORIGINS)
REM  3. restarts Ollama and downloads the reading model (about 2 GB, once)
REM  Nothing is sent anywhere: the model runs on this computer.
REM ---------------------------------------------------------------
setlocal
title Raft setup
set "RAFT_SITE=https://nivi9944.github.io"
set "RAFT_MODEL=qwen2.5:3b"
set "OLLAMA_EXE=%LOCALAPPDATA%\Programs\Ollama\ollama.exe"
set "OLLAMA_APP=%LOCALAPPDATA%\Programs\Ollama\ollama app.exe"

echo.
echo   Raft setup  ^|  books that hold hands
echo   -----------------------------------------
echo.

if not exist "%OLLAMA_EXE%" (
  where ollama >nul 2>nul && (for /f "delims=" %%i in ('where ollama') do set "OLLAMA_EXE=%%i")
)
if not exist "%OLLAMA_EXE%" (
  echo [1/3] Ollama not found. Installing it with winget...
  winget install --id Ollama.Ollama -e --accept-source-agreements --accept-package-agreements
  if not exist "%OLLAMA_EXE%" (
    echo.
    echo   Could not install Ollama automatically.
    echo   Please install it from https://ollama.com/download and run this file again.
    pause
    exit /b 1
  )
) else (
  echo [1/3] Ollama is installed.
)

echo [2/3] Allowing %RAFT_SITE% to reach Ollama on this computer...
setx OLLAMA_ORIGINS "%RAFT_SITE%" >nul
set "OLLAMA_ORIGINS=%RAFT_SITE%"
taskkill /F /IM "ollama app.exe" >nul 2>nul
taskkill /F /IM "ollama.exe" >nul 2>nul
timeout /t 2 /nobreak >nul
if exist "%OLLAMA_APP%" (
  start "" "%OLLAMA_APP%"
) else (
  start "" /min "%OLLAMA_EXE%" serve
)
timeout /t 6 /nobreak >nul

echo [3/3] Downloading the reading model %RAFT_MODEL% (about 2 GB, only once)...
"%OLLAMA_EXE%" pull %RAFT_MODEL%
if errorlevel 1 (
  echo   The download failed. Check your internet connection and run this file again.
  pause
  exit /b 1
)

echo.
echo   All set. Open %RAFT_SITE%/edgechat-raft/
echo   If your browser asks to let the site reach your local network, allow it.
echo.
start "" "%RAFT_SITE%/edgechat-raft/setup.html"
pause
