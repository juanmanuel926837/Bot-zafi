import fs from 'fs';
import path from 'path';
import { google } from 'googleapis';
import { oauth2Client } from './calendar.js';

const drive = google.drive({ version: 'v3', auth: oauth2Client });

/**
 * Busca una subcarpeta por nombre dentro de una carpeta padre. Si no existe, la crea.
 * @param {string} folderName - El nombre de la carpeta a buscar o crear.
 * @param {string} parentId - El ID de la carpeta principal ("Cosas de ZAFIRO").
 * @returns {string} El ID de la subcarpeta (existente o recién creada).
 */
export async function getOrCreateFolder(folderName, parentId) {
    try {
        // 1. Buscar si la carpeta ya existe
        const query = `mimeType='application/vnd.google-apps.folder' and name='${folderName}' and '${parentId}' in parents and trashed=false`;
        const res = await drive.files.list({
            q: query,
            fields: 'files(id, name)',
            spaces: 'drive',
        });

        if (res.data.files.length > 0) {
            console.log(`📁 Subcarpeta "${folderName}" encontrada. ID: ${res.data.files[0].id}`);
            return res.data.files[0].id;
        }

        // 2. Si no existe, crearla
        console.log(`🆕 Creando nueva subcarpeta "${folderName}" dentro de ${parentId}...`);
        const fileMetadata = {
            name: folderName,
            mimeType: 'application/vnd.google-apps.folder',
            parents: [parentId]
        };
        const folder = await drive.files.create({
            resource: fileMetadata,
            fields: 'id'
        });
        console.log(`✅ Subcarpeta creada con ID: ${folder.data.id}`);
        return folder.data.id;

    } catch (error) {
        console.error(`❌ Error buscando/creando carpeta ${folderName}:`, error.message);
        throw error;
    }
}

/**
 * Sube un archivo a Google Drive.
 * @param {string} filePath - Ruta local al archivo.
 * @param {string} mimeType - Tipo MIME del archivo.
 * @param {string} fileName - Nombre del archivo guardado.
 * @param {string} subFolderName - Opcional. Nombre de la subcarpeta donde se guardará.
 * @returns {Object} Datos del archivo (link).
 */
export async function uploadFileToDrive(filePath, mimeType, fileName, subFolderName = null) {
    try {
        console.log(`☁️ Subiendo archivo a Drive: ${fileName}...`);
        const ROOT_FOLDER_ID = '1nplQBFuqH-7Au_zW6Uywl0hCdCMrI-Ws'; // Carpeta "cosas de ZAFIRO"
        
        let destinationFolderId = ROOT_FOLDER_ID;

        // Si el usuario pidió una subcarpeta, obtenemos o creamos su ID
        if (subFolderName && subFolderName.trim() !== '') {
            destinationFolderId = await getOrCreateFolder(subFolderName.trim(), ROOT_FOLDER_ID);
        }

        const fileMetadata = {
            name: fileName,
            parents: [destinationFolderId] 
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
