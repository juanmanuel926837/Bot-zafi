@echo off
color 0E
title GENERADOR DE ACCESO A GOOGLE CALENDAR
echo ==============================================================
echo   INICIANDO EL RENOVADOR DE PERMISOS DE CALENDARIO...
echo ==============================================================
echo.
cd ..\..\
node scripts/get_refresh_token.js
echo.
echo ==============================================================
echo   SI OBTUVISTE TU TOKEN (Las letras largas), COPIALAS Y PEGALAS EN RENDER.
echo ==============================================================
pause
