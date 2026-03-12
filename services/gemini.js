import { GoogleGenerativeAI } from "@google/generative-ai";
import fs from "fs";
import dotenv from "dotenv";
import PDFParser from "pdf2json";

dotenv.config();

// Ya no se inicializa globalmente con una sola llave
// const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

let currentKeyIndex = 0;

/**
 * Ejecuta una operación de Gemini intentando con múltiples llaves y modelos.
 * Evita fallos si una cuenta llega al límite (429 Too Many Requests).
 */
async function executeWithGeminiFallback(operationName, executeFn) {
    const keysStrings = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY;
    if (!keysStrings) {
        throw new Error("GEMINI_API_KEYS no configurada. Añádelas en tu archivo .env separadas por comas.");
    }

    const keys = keysStrings.split(',').map(k => k.trim()).filter(k => k.length > 0);
    const modelsToTry = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash-8b"];

    let lastError = null;

    // Intentar con cada llave del pool
    for (let i = 0; i < keys.length; i++) {
        const keyIndex = (currentKeyIndex + i) % keys.length;
        const key = keys[keyIndex];
        const client = new GoogleGenerativeAI(key);

        // Con cada llave, intentar con los modelos configurados en orden
        for (const modelName of modelsToTry) {
            try {
                const result = await executeFn(client, modelName);

                // Éxito: Avanzar el índice global para el próximo request general
                currentKeyIndex = (keyIndex + 1) % keys.length;
                return result;
            } catch (error) {
                lastError = error;
                const status = error.status || error.message.split('\n')[0].substring(0, 100);
                console.warn(`⚠️ [Gemini Fallback - ${operationName}] Key #${keyIndex + 1}/${keys.length} Modelo ${modelName} falló:`, status);
            }
        }
    }

    console.error(`❌ [Gemini Fatal - ${operationName}] Todas las llaves y modelos fallaron.`);
    throw lastError || new Error("No hay llaves disponibles o todas han excedido su cuota (429).");
}

/**
 * Lee la imagen y la convierte a GoogleGenerativeAI.Part object
 */
function fileToGenerativePart(path, mimeType) {
    return {
        inlineData: {
            data: Buffer.from(fs.readFileSync(path)).toString("base64"),
            mimeType
        },
    };
}

/**
 * Recibe una imagen temporal y extrae el texto usando Gemini Vision
 */
export async function analyzeImageWithGemini(imagePath, mimeType = "image/jpeg") {
    try {
        const prompt = `Analiza esta imagen y extrae TODO el texto útil que encuentres referente a citas, eventos, invitaciones o reuniones (lugares, fechas, horas, nombres). 
    Si la imagen es solo un afiche o póster, redáctalo de manera que pueda entenderlo un modelo de Inteligencia artificial encargado de crear un evento de Google Calendar. 
    Si la imagen no tiene información de eventos, resume brevemente qué es.`;

        const imageParts = [fileToGenerativePart(imagePath, mimeType)];

        return await executeWithGeminiFallback('Vision', async (client, modelName) => {
            const model = client.getGenerativeModel({ model: modelName });
            const result = await model.generateContent([prompt, ...imageParts]);
            const response = await result.response;
            return response.text().trim();
        });

    } catch (error) {
        console.error("❌ Error en Gemini Vision API:", error.message);
        return null;
    }
}

/**
 * Chat conversacional con Gemini manteniendo contexto (Modo Súper Inteligente)
 */
export async function chatWithGemini(prompt, history = []) {
    try {
        return await executeWithGeminiFallback('Chat', async (client, modelName) => {
            const model = client.getGenerativeModel({
                model: modelName,
                systemInstruction: "MODO EXPERTO: Eres Zafiro, un asistente de IA altamente avanzado y experto. Responde conversacionalmente, con precisión y de forma brillante. Usa emojis esporádicamente para dar vida a la charla."
            });

            const chat = model.startChat({ history: history });
            const result = await chat.sendMessage(prompt);
            const response = await result.response;
            return response.text().trim();
        });
    } catch (error) {
        console.error("❌ Error en chatWithGemini:", error.message);
        return "⚠️ *Hubo un error al comunicar con Gemini.* Es posible que tus llaves API hayan llegado a su límite gratuito (429 Too Many Requests) o se hayan agotado. Revisa tus correos de Google Cloud o intenta más tarde.";
    }
}

/**
 * Chat rápido y sin memoria con Gemini (Ideal para fallbacks y ahorrar RAM)
 */
export async function statelessChatWithGemini(prompt, systemInstruction) {
    try {
        return await executeWithGeminiFallback('StatelessChat', async (client, modelName) => {
            const model = client.getGenerativeModel({
                model: modelName,
                systemInstruction: systemInstruction
            });

            const result = await model.generateContent(prompt);
            const response = await result.response;
            return response.text().trim();
        });
    } catch (error) {
        console.error("❌ Error en statelessChatWithGemini:", error.message);
        return "⚠️ *Falla del sistema cognitivo temporal.*";
    }
}

// ─── Helper: Extraer texto de un PDF localmente con pdf2json ───────────────
function extractTextFromPDF(pdfPath) {
    return new Promise((resolve, reject) => {
        const pdfParser = new PDFParser();
        pdfParser.on("pdfParser_dataError", reject);
        pdfParser.on("pdfParser_dataReady", (pdfData) => {
            const text = decodeURIComponent(
                pdfData.Pages
                    .flatMap(page => page.Texts)
                    .map(t => t.R.map(r => r.T).join(' '))
                    .join('\n')
            );
            resolve(text.trim());
        });
        pdfParser.loadPDF(pdfPath);
    });
}

/**
 * Analiza un documento PDF con Gemini y devuelve un análisis estructurado en JSON.
 * ESTRATEGIA: Extrae el texto localmente con pdf2json y lo envía a Gemini como texto plano,
 * evitando el error 404 del inlineData/File API.
 */
export async function analyzePDFWithGemini(pdfPath) {
    try {
        // 1. Extraer el texto del PDF de forma local (sin API de terceros)
        console.log('📖 Extrayendo texto del PDF localmente...');
        const pdfText = await extractTextFromPDF(pdfPath);

        if (!pdfText || pdfText.length < 10) {
            throw new Error('No se pudo extraer texto del PDF. Puede ser un PDF escaneado sin capa de texto.');
        }

        console.log(`✅ Texto extraído: ${pdfText.length} caracteres. Enviando a Gemini...`);

        // 2. Enviar el texto a Gemini como prompt normal (máx. 100k chars para no exceder límite)
        const textToSend = pdfText.substring(0, 100000);

        const prompt = `Eres un analista profesional. Analiza el siguiente texto extraído de un documento PDF y devuelve tu análisis en formato JSON ESTRICTO con esta estructura exacta:

{
  "title": "Título descriptivo del documento",
  "sections": [
    {
      "title": "Nombre de la sección o tema",
      "points": ["Punto clave 1", "Punto clave 2", "Punto clave 3"]
    }
  ],
  "conclusions": ["Conclusión 1", "Conclusión 2", "Conclusión 3"]
}

REGLAS:
- Genera entre 3 y 8 secciones según la complejidad del documento.
- Cada sección debe tener entre 2 y 5 puntos clave.
- Los puntos deben ser oraciones completas y claras, NO copiar textualmente.
- Genera entre 2 y 4 conclusiones accionables.
- Responde SOLO con el JSON, sin texto adicional, sin markdown, sin backticks.

TEXTO DEL DOCUMENTO:
${textToSend}`;

        return await executeWithGeminiFallback('PDF', async (client, modelName) => {
            const model = client.getGenerativeModel({ model: modelName });

            const result = await model.generateContent(prompt);
            const response = await result.response;
            let text = response.text().trim();

            // Limpiar posibles backticks de markdown que Gemini añada
            text = text.replace(/```json/g, '').replace(/```/g, '').trim();

            const analysis = JSON.parse(text);
            console.log(`✅ Análisis PDF completado (${modelName}):`, analysis.title);
            return analysis;
        });

    } catch (error) {
        console.error("❌ Error analizando PDF con Gemini:", error.message);
        throw error;
    }
}

/**
 * Analiza texto ya extraído (de Word, PPT, Excel, etc.) con Gemini 
 * y devuelve el mismo JSON estructurado que analyzePDFWithGemini.
 */
export async function analyzeTextAsDocument(textContent) {
    const prompt = `Eres un analista profesional. Analiza el siguiente texto extraído de un documento y devuelve tu análisis en formato JSON ESTRICTO con esta estructura exacta:

{
  "title": "Título descriptivo del documento",
  "sections": [
    {
      "title": "Nombre de la sección o tema",
      "points": ["Punto clave 1", "Punto clave 2", "Punto clave 3"]
    }
  ],
  "conclusions": ["Conclusión 1", "Conclusión 2", "Conclusión 3"]
}

REGLAS:
- Genera entre 3 y 8 secciones según la complejidad del documento.
- Cada sección debe tener entre 2 y 5 puntos clave.
- Los puntos deben ser oraciones completas y claras, NO copiar textualmente.
- Genera entre 2 y 4 conclusiones accionables.
- Responde SOLO con el JSON, sin texto adicional, sin markdown, sin backticks.

TEXTO DEL DOCUMENTO:
${textContent}`;

    return await executeWithGeminiFallback('DocumentAnalysis', async (client, modelName) => {
        const model = client.getGenerativeModel({ model: modelName });
        const result = await model.generateContent(prompt);
        const response = await result.response;
        let text = response.text().trim();
        text = text.replace(/```json/g, '').replace(/```/g, '').trim();
        const analysis = JSON.parse(text);
        console.log(`✅ Análisis de documento completado (${modelName}):`, analysis.title);
        return analysis;
    });
}


export async function generateAdvancedHTMLWithGemini(pdfPath) {
    try {
        console.log('📖 Extrayendo texto del PDF para diseño avanzado...');
        const pdfText = await extractTextFromPDF(pdfPath);

        if (!pdfText || pdfText.length < 10) {
            throw new Error('No se pudo extraer texto del PDF. Puede ser un PDF escaneado sin capa de texto.');
        }

        console.log(`✅ Texto extraído: ${pdfText.length} caracteres. Solicitando diseño HTML a Gemini...`);
        const textToSend = pdfText.substring(0, 100000);

        const prompt = `Eres un diseñador editorial experto y desarrollador Frontend de élite. Tu objetivo es tomar el texto extraído de un documento PDF proporcionado a continuación y transformarlo en un reporte ejecutivo visualmente impresionante en código HTML5 puro. 

Este HTML será procesado por Puppeteer para generar un PDF de alta calidad en formato A4 para imprimir o leer digitalmente. No puedes usar librerías externas ni JavaScript, TODO el diseño debe resolverse con CSS puro (flexbox, grid, gradients, variables) incrustado en la etiqueta <style>. 

REGLAS ESTRICTAS DE DISEÑO:
1. TEMA OSCURO EJECUTIVO: El fondo general debe ser negro elegante (#0a0a0a). Los contenedores y tarjetas deben usar grises carbón (#151515, #1e1e1e) con bordes o brillos sutiles en azul eléctrico (#00d4ff) para destacar. El texto principal debe ser un gris claro muy legible (#e0e0e0).
2. TIPOGRAFÍA: Importa e utiliza EXCLUSIVAMENTE Google Fonts: 'Orbitron' para títulos (h1, h2, h3) dándole un toque tecnológico, y 'Rajdhani' (peso 400 y 600) para todo el cuerpo de texto, descripciones y tablas.
3. LONGITUD: El diseño debe producir MÍNIMO 8 páginas A4. Si el documento original es corto, DEBES expandir y enriquecer la información: infiere contextos, redacta introducciones amplias, elabora sobre los puntos clave e inventa ejemplos ilustrativos pertinentes para que la longitud y valor visual justifiquen un reporte completo. Bajo NINGUNA circunstancia generes un resumen de un párrafo.
4. PROHIBICIONES: ABSOLUTAMENTE PROHIBIDO devolver texto plano, markdown o simples viñetas (ul/li) sin un profundo tratamiento de estilo CSS. Si vas a listar puntos, conviértelos en tarjetas (cards) visuales, grillas (CSS Grid) o representaciones de timeline.
5. PÁGINAS FORZADAS (Usa la propiedad CSS \`page-break-after: always;\` para forzar cortes):
   - PÁGINA 1: PORTADA IMPACTANTE. Debe abarcar toda la página con un gradiente oscuro, el TÍTULO grande del documento, subtítulo, nombre del autor/bot y fecha.
   - PÁGINA 2: ÍNDICE VISUAL. Una tabla de contenidos estilizada que muestre las secciones principales organizadas en bloques.
   - PÁGINAS INTERNAS (Mínimo 6 secciones): Cada sección debe explorar un tema distinto del documento. Alterna estructuras visuales: no repitas el mismo layout en la sección 3 que en la 4.
6. ELEMENTOS VISUALES OBLIGATORIOS (Construidos solo con HTML/CSS):
   - Gráficas CSS: Si mencionas porcentajes o números, diseña barras de progreso o "donuts" usando bordes redondeados y gradientes (ej: un div con un \`width\` porcentual de relleno progresivo).
   - Timeline Analítico: Si hay pasos, evolución o historia, plásmalo usando una línea vertical en CSS de la cual salgan cajas de información a los costados.
   - Tablas Estilizadas: Si hay comparaciones o múltiples datos, usa un elemento <table> pero estilízalo con estética Cyberpunk/Futurista: bordes sutiles en #00d4ff, filas alternas tenuemente sombreadas en gris, y tipografía en negrita para las cabeceras.
7. PÁGINA FINAL: Conclusiones clave (Highlights). Una página final con fondo ligeramente azul (#050b14) y cajas de texto de alto contraste destacando 3 a 5 conclusiones críticas y recomendaciones ejecutivas dictaminadas por tu IA.

TU RESPUESTA ÚNICAMENTE DEBE CONTENER EL CÓDIGO HTML (empezando con <!DOCTYPE html> y terminando con </html>). No digas "aquí tienes el código" ni uses bloques markdown (\`\`\`html), solo manda estrictamente la cadena de texto HTML para inyección directa.

TEXTO DEL DOCUMENTO A PROCESAR Y ENRIQUECER:
${textToSend}`;

        return await executeWithGeminiFallback('HTML_PDF', async (client, modelName) => {
            const model = client.getGenerativeModel({ model: modelName });

            const result = await model.generateContent(prompt);
            const response = await result.response;
            let text = response.text().trim();

            // Limpiar block quotes markdown html por si acaso
            text = text.replace(/```html/g, '').replace(/```/g, '').trim();
            // Algunas veces Gemini devuelve texto antes o después del HTML
            const match = text.match(/<html[\s\S]*?<\/html>/i);
            if (match) {
                text = match[0];
            }

            console.log(`✅ Diseño HTML avanzado completado (${modelName}) - Tamaño: ${text.length} caracteres.`);
            return text;
        });

    } catch (error) {
        console.error("❌ Error generando HTML avanzado con Gemini:", error.message);
        throw error;
    }
}

/**
 * Analiza el mensaje del usuario con Gemini para extraer intenciones
 */
export async function analyzeTextIntentWithGemini(text) {
    try {
        const now = new Date();
        const peruOffset = 5 * 60 * 60 * 1000;
        const peruTime = new Date(now.getTime() - peruOffset);
        const dateString = peruTime.toISOString().replace('T', ' ').substring(0, 19) + ' (UTC-5 Peru)';

        const prompt = `Fecha/Hora actual: ${dateString}.
Analiza el mensaje del usuario y determina su intención principal. Devuelve tu respuesta EXACTAMENTE en este formato JSON, eligiendo uno de los 4 escenarios (NOTA: Si es una charla casual como hablar de palomas, una simple reacción, o responder dudas generales, elige Escenario 4):

Escenario 1: Agendar Evento
Si el usuario quiere crear/agendar una cita/reunión.
{
  "intent": "calendar_event",
  "summary": "Título en español",
  "description": "Texto",
  "start": "fecha ISO8601",
  "end": "fecha ISO8601",
  "requires_meet": false
}

Escenario 2: Agregar Contacto
Si el usuario pide guardar/agregar un número o contacto nuevo.
{
  "intent": "add_contact",
  "contactName": "Nombre de la persona",
  "contactNumber": "Número de teléfono"
}

Escenario 3: Enviar Mensaje a Contacto
Si el usuario pide mandar un mensaje a alguien que ya debería estar guardado.
{
  "intent": "send_message_to_contact",
  "contactName": "Nombre de la persona destintaria",
  "messageToSend": "Contenido del mensaje a enviar"
}

Escenario 4: Ninguna de las anteriores / Conversación General
{
  "intent": "none"
}

Escenario 5: Reenviar Archivo Multimedia a Contacto
Si el usuario grabó un audio o subió una foto y en ese mismo instante pide "envíale este audio/foto a [Nombre]".
{
  "intent": "forward_media",
  "contactName": "Nombre de la persona destintaria",
  "attachedMessage": "Contenido extra"
}

Escenario 6: Crear Carpeta en Google Drive
Si el usuario pide crear una carpeta (vacía) en Google Drive.
{
  "intent": "create_folder",
  "folderName": "Nombre exacto de la carpeta a crear"
}

Escenario 7: Consultar el Clima
Si el usuario pregunta por el clima, temperatura, lluvia, tiempo meteorológico de cualquier ciudad o lugar.
{
  "intent": "weather",
  "cityName": "Nombre de la ciudad en español tal como lo dijo el usuario"
}

Reglas:
- Fechas relativas a ISO8601. Duración evento: 1 hora.
- Número de teléfono: déjalo exactamente como lo dictan.
- Responde SOLO con JSON válido. 

Mensaje del usuario: ${text}`;

        return await executeWithGeminiFallback('IntentAnalyzer', async (client, modelName) => {
            const model = client.getGenerativeModel({ model: modelName });
            const result = await model.generateContent(prompt);
            const response = await result.response;
            let content = response.text().trim();
            content = content.replace(/```json/g, '').replace(/```/g, '').trim();
            const parsed = JSON.parse(content);
            console.log('✅ Evento Gemini:', parsed);
            return parsed;
        });

    } catch (error) {
        console.error('❌ IA Gemini Intent falló:', error.message);
        return { intent: 'none', error: error.message };
    }
}
