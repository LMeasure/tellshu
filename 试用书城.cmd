@echo off
cd /d "%~dp0"
echo Open http://127.0.0.1:4174/discover?tab=classics and keep this window open.
node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4174 --strictPort --outDir data/book-audit/preview-editions --open "/discover?tab=classics"
if errorlevel 1 pause
