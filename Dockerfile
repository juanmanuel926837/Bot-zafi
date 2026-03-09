# Usar una imagen base ligera de Node.js
FROM node:20-slim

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
