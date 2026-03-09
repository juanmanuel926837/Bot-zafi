#!/bin/bash
# =========================================================
# start.sh - Script de Arranque para Docker (Render)
# Levanta la API Python y Zafiro en paralelo
# =========================================================

echo "⏳ [1/2] Iniciando Web Server NotebookLM (Puerto 3000)..."
export PORT=3000
python3 notebooklm_api/server.py &

echo "⏳ [2/2] Iniciando Zafiro WhatsApp Bot (Puerto 3001)..."
export PORT=3001
npm start
