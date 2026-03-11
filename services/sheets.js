import { google } from 'googleapis';
import { oauth2Client } from './calendar.js';

const sheets = google.sheets({ version: 'v4', auth: oauth2Client });
const drive = google.drive({ version: 'v3', auth: oauth2Client });

const SPREADSHEET_NAME = 'Contactos Zafiro';
const ROOT_FOLDER_ID = '1nplQBFuqH-7Au_zW6Uywl0hCdCMrI-Ws'; // Carpeta "cosas de ZAFIRO"

/**
 * Busca el ID del archivo de Google Sheets "Contactos Zafiro" en la carpeta madre.
 * Si no existe, lo crea con sus cabeceras.
 * @returns {Promise<string>} El spreadsheetId.
 */
async function getOrCreateContactsSheet() {
    try {
        // 1. Buscar si la hoja ya existe
        const query = `mimeType='application/vnd.google-apps.spreadsheet' and name='${SPREADSHEET_NAME}' and '${ROOT_FOLDER_ID}' in parents and trashed=false`;
        const res = await drive.files.list({
            q: query,
            fields: 'files(id, name)',
            spaces: 'drive',
        });

        if (res.data.files.length > 0) {
            const existingId = res.data.files[0].id;
            
            // Verificar que la pestaña "Contactos" exista realmente
            try {
                await sheets.spreadsheets.values.get({
                    spreadsheetId: existingId,
                    range: "Contactos!A1",
                });
            } catch (tabError) {
                // La pestaña "Contactos" no existe, intentar repararla
                console.log('⚠️ Pestaña "Contactos" no encontrada. Reparando estructura...');
                
                // Obtener las pestañas actuales
                const sheetInfo = await sheets.spreadsheets.get({
                    spreadsheetId: existingId,
                    fields: 'sheets.properties'
                });
                
                const existingSheets = sheetInfo.data.sheets || [];
                const firstSheet = existingSheets[0];
                const hasContactos = existingSheets.some(s => s.properties.title === 'Contactos');
                const hasArchivos = existingSheets.some(s => s.properties.title === 'Archivos Subidos');
                
                const requests = [];
                
                // Renombrar la primera pestaña a "Contactos" si no existe
                if (!hasContactos && firstSheet) {
                    requests.push({
                        updateSheetProperties: {
                            properties: { sheetId: firstSheet.properties.sheetId, title: 'Contactos' },
                            fields: 'title'
                        }
                    });
                }
                
                // Crear "Archivos Subidos" si no existe
                if (!hasArchivos) {
                    requests.push({
                        addSheet: {
                            properties: { title: 'Archivos Subidos' }
                        }
                    });
                }
                
                if (requests.length > 0) {
                    await sheets.spreadsheets.batchUpdate({
                        spreadsheetId: existingId,
                        requestBody: { requests }
                    });
                    console.log('✅ Estructura de pestañas reparada correctamente.');
                }
                
                // Añadir cabeceras si faltan
                await sheets.spreadsheets.values.update({
                    spreadsheetId: existingId,
                    range: "Contactos!A1:B1",
                    valueInputOption: 'USER_ENTERED',
                    requestBody: { values: [['Nombre', 'Número de Teléfono']] }
                });
                
                if (!hasArchivos) {
                    await sheets.spreadsheets.values.update({
                        spreadsheetId: existingId,
                        range: "'Archivos Subidos'!A1:C1",
                        valueInputOption: 'USER_ENTERED',
                        requestBody: { values: [['Nombre del Archivo', 'Enlace Google Drive', 'Fecha de Subida']] }
                    });
                }
            }
            
            return existingId;
        }

        // 2. Si no existe, crear un nuevo archivo de Google Sheets
        console.log(`🆕 Creando nueva Hoja de Contactos "${SPREADSHEET_NAME}"...`);
        
        const sheet = await sheets.spreadsheets.create({
            resource: {
                properties: {
                    title: SPREADSHEET_NAME
                }
            },
            fields: 'spreadsheetId'
        });

        const spreadsheetId = sheet.data.spreadsheetId;

        // Mover el archivo recién creado a la carpeta "Cosas de ZAFIRO"
        const file = await drive.files.get({
            fileId: spreadsheetId,
            fields: 'parents'
        });
        const previousParents = file.data.parents ? file.data.parents.join(',') : '';
        await drive.files.update({
            fileId: spreadsheetId,
            addParents: ROOT_FOLDER_ID,
            removeParents: previousParents,
            fields: 'id, parents'
        });

        // 3. Renombrar "Sheet1" a "Contactos" y crear nueva hoja "Archivos Subidos" PRIMERO
        await sheets.spreadsheets.batchUpdate({
            spreadsheetId: spreadsheetId,
            requestBody: {
                requests: [
                    {
                        updateSheetProperties: {
                            properties: { sheetId: 0, title: 'Contactos' },
                            fields: 'title'
                        }
                    },
                    {
                        addSheet: {
                            properties: { title: 'Archivos Subidos' }
                        }
                    }
                ]
            }
        });

        // 4. Ahora añadir cabeceras con los nombres FINALES de las hojas 
        await sheets.spreadsheets.values.update({
            spreadsheetId: spreadsheetId,
            range: "Contactos!A1:B1",
            valueInputOption: 'USER_ENTERED',
            requestBody: {
                values: [['Nombre', 'Número de Teléfono']]
            }
        });

        // 5. Añadir cabeceras a "Archivos Subidos"
        await sheets.spreadsheets.values.update({
            spreadsheetId: spreadsheetId,
            range: "'Archivos Subidos'!A1:C1", 
            valueInputOption: 'USER_ENTERED',
            requestBody: {
                values: [['Nombre del Archivo', 'Enlace Google Drive', 'Fecha de Subida']]
            }
        });

        console.log(`✅ Base de Contactos y Archivos creada con ID: ${spreadsheetId}`);
        return spreadsheetId;

    } catch (error) {
        console.error(`❌ Error buscando/creando la Hoja de Contactos:`, error.message);
        throw error;
    }
}

/**
 * Añade un nuevo contacto a la hoja de cálculo.
 * @param {string} name - Nombre del contacto.
 * @param {string} number - Número de teléfono (preferiblemente con código de país).
 * @returns {Promise<void>}
 */
export async function addContact(name, number) {
    try {
        const spreadsheetId = await getOrCreateContactsSheet();
        
        console.log(`📝 Añadiendo contacto: ${name} - ${number}`);

        await sheets.spreadsheets.values.append({
            spreadsheetId: spreadsheetId,
            range: "Contactos!A:B", // Busca la última fila vacía en la pestaña Contactos
            valueInputOption: 'USER_ENTERED',
            insertDataOption: 'INSERT_ROWS',
            requestBody: {
                values: [[name, number]]
            }
        });

        console.log(`✅ Contacto añadido correctamente.`);
    } catch (error) {
        console.error(`❌ Error añadiendo contacto a Sheets:`, error.message);
        throw error;
    }
}

/**
 * Busca el número de un contacto dado su nombre en la hoja de cálculo.
 * @param {string} searchName - Nombre del contacto a buscar.
 * @returns {Promise<string|null>} El número de teléfono, o null si no se encuentra.
 */
export async function getContactNumber(searchName) {
    try {
        const spreadsheetId = await getOrCreateContactsSheet();
        
        const response = await sheets.spreadsheets.values.get({
            spreadsheetId: spreadsheetId,
            range: "Contactos!A:B", // Traer todos los datos con la pestaña explícita
        });

        const rows = response.data.values;
        if (!rows || rows.length === 0) {
            console.log('📂 La hoja de contactos está vacía.');
            return null;
        }

        const normalizedSearch = searchName.trim().toLowerCase();

        // Buscar en cada fila (ignorando la cabecera en fila 0)
        for (let i = 1; i < rows.length; i++) {
            const row = rows[i];
            const nameInSheet = row[0] ? row[0].trim().toLowerCase() : '';
            if (nameInSheet.includes(normalizedSearch) || normalizedSearch.includes(nameInSheet)) {
                console.log(`🔍 Contacto encontrado: ${row[0]} -> ${row[1]}`);
                return row[1]; // Retorna el número original
            }
        }

        console.log(`🔍 Contacto no encontrado: ${searchName}`);
        return null;

    } catch (error) {
        console.error(`❌ Error buscando contacto en Sheets:`, error.message);
        throw error;
    }
}

/**
 * Registra un archivo subido a Drive en la hoja "Archivos Subidos".
 * @param {string} fileName - Nombre del archivo.
 * @param {string} driveLink - Enlace web (webViewLink) del archivo en Drive.
 * @returns {Promise<void>}
 */
export async function logUploadedFile(fileName, driveLink) {
    try {
        const spreadsheetId = await getOrCreateContactsSheet();
        
        console.log(`📝 Registrando archivo en Sheets: ${fileName}`);

        const dateStr = new Date().toLocaleString('es-ES', { timeZone: 'America/Lima' });

        await sheets.spreadsheets.values.append({
            spreadsheetId: spreadsheetId,
            range: "'Archivos Subidos'!A:C", // Busca la última fila vacía
            valueInputOption: 'USER_ENTERED',
            insertDataOption: 'INSERT_ROWS',
            requestBody: {
                values: [[fileName, driveLink, dateStr]]
            }
        });

        console.log(`✅ Archivo registrado en Sheets correctamente.`);
    } catch (error) {
        console.error(`❌ Error registrando archivo en Sheets:`, error.message);
        // No lanzamos error para no interrumpir el flujo principal del bot de Drive
    }
}
