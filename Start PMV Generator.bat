@echo off
cd /d "%~dp0"
echo PMV Generator
echo Open http://127.0.0.1:8765 in Chrome or Edge.
echo Leave this window open while you use it. Close it to stop.
start "" "http://127.0.0.1:8765"
python -m http.server 8765 --bind 127.0.0.1
