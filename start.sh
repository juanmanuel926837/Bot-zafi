#!/bin/bash
# =========================================================
# start.sh - Script de Arranque para Docker (Render)
# Levanta la API Python y Zafiro en paralelo
# =========================================================

# Render asigna un puerto dinámico en la variable $PORT.
# Lo guardamos para que Zafiro (Node) lo use y pase el Health Check.
RENDER_PORT="${PORT:-3001}"

echo "⏳ [1/2] Iniciando Web Server NotebookLM (Puerto interno 3000)..."
# Forzamos Python al 3000 que es nuestro puerto privado entre contenedores
export PORT=3000
python3 notebooklm_api/server.py &

echo "⏳ [2/2] Iniciando Zafiro WhatsApp Bot (Puerto ${RENDER_PORT})..."
# Le devolvemos a Node el puerto que Render requiere
export PORT=$RENDER_PORT
npm start
