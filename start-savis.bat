@echo off
rem Starts SAViS on Windows. The first run sets up its own Python packages in .venv.
cd /d "%~dp0"
if exist .venv\ready goto run
py -3 -m venv .venv || goto nopython
.venv\Scripts\python -m pip install -r requirements.txt || goto failed
echo ok> .venv\ready
:run
.venv\Scripts\python server\savis_server.py %*
pause
exit /b
:nopython
echo Python 3 was not found. Install it from python.org, then run this again.
pause
exit /b 1
:failed
echo The packages could not be installed. Check the internet connection, then run this again.
pause
exit /b 1
