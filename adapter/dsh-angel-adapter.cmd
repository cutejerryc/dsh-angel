@echo off
rem dsh-angel-adapter: runner shim -> node dist/adapter.js
rem The polyglot runner only takes an executable path; this points it at the TS build.
setlocal
node "%~dp0dist\adapter.js" %*
exit /b %ERRORLEVEL%
