@echo off
color 0A
title GENERADOR DE PASE DE ZAFIRO PARA LA NUBE

echo ==============================================================
echo   INSTALANDO COMPONENTES MAGICOS DE WHATSAPP (Demora 1 min)
echo ==============================================================
call npm install
cls

echo ==============================================================
echo   INICIANDO PANTALLA DE CONEXION...
echo ==============================================================
node index.js
pause
