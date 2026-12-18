@echo off
rem Double-click: builds the app and starts it on your real profile (same as "npm run app").
rem The first time (or after an interrupted install) it installs what the app needs: node_modules\electron\path.txt
rem is written last, after the Electron binary is unpacked, so its absence means the install is missing or incomplete.
rem Keep this window open while the app runs; it shows the app log and closes when you quit the app.
cd /d "%~dp0"
where npm >nul 2>nul || (
  echo Night Harvest needs Node.js. Install the LTS version from https://nodejs.org and start this file again.
  pause
  exit /b 1
)
node -e "const [a, b] = process.versions.node.split('.').map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)" || (
  echo Night Harvest needs Node.js 22.12 or newer. Install the LTS version from https://nodejs.org and start this file again.
  pause
  exit /b 1
)
if not exist "node_modules\electron\path.txt" (
  call npm run setup
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
call npm run app
if errorlevel 1 pause
