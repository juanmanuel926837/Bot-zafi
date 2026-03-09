# =========================================================
# start_local.ps1 - Inicia Zafiro y NLM localmente en Windows
# =========================================================

Write-Host "Iniciando NotebookLM API en el puerto 3000..." -ForegroundColor Cyan
$env:PORT="3000"
Start-Process -NoNewWindow -FilePath "notebooklm_api\venv\Scripts\python.exe" -ArgumentList "notebooklm_api\server.py"

Write-Host "Iniciando WhatsApp Zafiro en el puerto 3001..." -ForegroundColor Yellow
$env:PORT="3001"
npm start
