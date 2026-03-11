import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';
import { oauth2Client } from './calendar.js';

const drive = google.drive({ version: 'v3', auth: oauth2Client });

/**
 * Sube un archivo a la raíz de Google Drive de la cuenta autenticada.
 * @param {string} filePath - Ruta absoluta o relativa local al archivo.
 * @param {string} mimeType - Tipo MIME del archivo (ej. 'application/pdf').
 * @param {string} fileName - Nombre con el que se guardará en Drive.
 * @returns {string} Enlace webViewLink o información del archivo subido.
 */
export async function uploadFileToDrive(filePath, mimeType, fileName) {
    try {
        console.log(`☁️ Subiendo archivo a Drive: ${fileName}...`);
        
        const fileMetadata = {
            name: fileName,
            // parents: ['id_de_carpeta'] // Podría añadirse después para guardarlo en una carpeta específica
        };
        
        const media = {
            mimeType: mimeType,
            body: fs.createReadStream(filePath),
        };

        const response = await drive.files.create({
            resource: fileMetadata,
            media: media,
            fields: 'id, webViewLink, webContentLink',
        });

        console.log(`✅ Archivo subido exitosamente a Drive. ID: ${response.data.id}`);
        
        // Asignar permisos públicos de lectura para que el link sea fácil de abrir (opcional, pero útil)
        await drive.permissions.create({
            fileId: response.data.id,
            requestBody: {
                role: 'reader',
                type: 'anyone',
            },
        });

        return response.data; // Devuelve { id, webViewLink, webContentLink }

    } catch (error) {
        console.error('❌ Error subiendo archivo a Google Drive:', error.message);
        throw error;
    }
}
