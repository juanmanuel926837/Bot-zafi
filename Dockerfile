# Usar una imagen base ligera de Node.js
FROM node:20-slim

# Instalar Python 3, pip y FFmpeg (vital para procesar audios de WhatsApp)
RUN apt-get update && apt-get install -y \
    python3 \
    python3-pip \
    python3-venv \
    ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Crear directorio de app
WORKDIR /usr/src/app

# Crear el entorno virtual de Python
ENV VIRTUAL_ENV=/opt/venv
RUN python3 -m venv $VIRTUAL_ENV
ENV PATH="$VIRTUAL_ENV/bin:$PATH"

# Copiar archivos de requerimientos primero (optimización de caché de capas)
COPY package*.json ./
COPY notebooklm_api/requirements.txt ./notebooklm_api/

# Instalar dependencias de Node y Python
RUN npm ci --omit=dev
RUN pip install --no-cache-dir -r notebooklm_api/requirements.txt

# Copiar el resto del código
COPY . .

# Hacer el script de inicio ejecutable
RUN chmod +x start.sh

# Exponer el puerto del bot Zafiro (Render usa el param PORT o 3000 por defecto)
EXPOSE 3001 3000

# Comando para iniciar ambos procesos
CMD ["./start.sh"]
