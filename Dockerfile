# Usar una imagen base ligera de Node.js
FROM node:20-slim

# Instalar dependencias necesarias para Puppeteer / Chromium
RUN apt-get update && apt-get install -y \
    chromium \
    fonts-ipafont-gothic fonts-wqy-zenhei fonts-thai-tlwg fonts-kacst fonts-freefont-ttf libxss1 \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# Configurar Puppeteer para saltarse la descarga de Chrome y usar el sistema
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

# Crear directorio de app
WORKDIR /usr/src/app

# Copiar archivos de requerimientos primero (optimización de caché de capas)
COPY package*.json ./

# Instalar dependencias de Node
RUN npm ci --omit=dev

# Copiar el resto del código
COPY . .

# Exponer el puerto del bot Zafiro (Render usa el param PORT o 3000 por defecto)
EXPOSE 3000 3001

# Comando para iniciar el proceso
CMD ["npm", "start"]
