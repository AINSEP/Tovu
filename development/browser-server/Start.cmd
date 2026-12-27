@echo off
setlocal
rem Use pushd so launching from Explorer or a different drive works.
pushd "%~dp0" || exit /b 1
".\runtime\node.exe" ".\development\scripts\start.mjs"
set "server_status=%errorlevel%"
popd
exit /b %server_status%
