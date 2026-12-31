@echo off
cd /d "%~dp0"
echo UltiPMV
echo Open http://127.0.0.1:8766 in Chrome or Edge.
echo Leave this window open while you use it. Close it to stop.
start "" "http://127.0.0.1:8766"
python server.py
