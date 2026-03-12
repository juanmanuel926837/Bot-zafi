import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState,
  downloadMediaMessage,
  fetchLatestWaWebVersion
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import dotenv from 'dotenv';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { transcribeAudio } from './services/groq.js';
import officeParser from 'officeparser';
import { createEvent, oauth2Client, checkAndNotifyUpcomingEvents } from './services/calendar.js';
import { analyzeImageWithGemini, chatWithGemini, analyzePDFWithGemini, generateAdvancedHTMLWithGemini, analyzeTextIntentWithGemini, statelessChatWithGemini, analyzeTextAsDocument } from './services/gemini.js';
import { generatePPT, generatePDFReport, generateProfessionalPDFReport } from './services/docgen.js';
import { getPersonalidad } from './personalidad.js';
import cron from 'node-cron';
import { getAINewsDigest } from './services/newsRadar.js';
import { uploadFileToDrive } from './services/drive.js';
import { getWeatherForCity } from './services/weather.js';

dotenv.config();

const app = express();
app.use(express.json({ limit: '50mb' }));

const PORT = process.env.PORT || 3000;
const RENDER_URL = process.env.RENDER_URL || '';
const ALLOWED_USERS = ['51901655069', '267567956517117'];

// ─── GESTOR DE SESIONES DE USUARIO (MÁQUINA DE ESTADOS) ───────────────
const userSessions = {};
const STATE_NORMAL = 'NORMAL';
const STATE_GEMINI = 'GEMINI';
const STATE_DOCUMENT = 'DOCUMENT';
const STATE_PROCESSING = 'PROCESSING'; // Bloqueado mientras analiza un archivo

function getUserState(from) {
  if (!userSessions[from]) {
    userSessions[from] = { state: STATE_NORMAL };
  }
  return userSessions[from].state;
}

function setUserState(from, state) {
  if (!userSessions[from]) {
    userSessions[from] = {};
  }
  userSessions[from].state = state;
}

function setUserDocData(from, analysis, tmpPath = null) {
  if (!userSessions[from]) userSessions[from] = {};
  userSessions[from].docAnalysis = analysis;
  userSessions[from].docPath = tmpPath;
}

function getUserDocData(from) {
  return {
    analysis: userSessions[from]?.docAnalysis || null,
    docPath: userSessions[from]?.docPath || null
  };
}

let sock = null;
let myJid = null; // Tu propio JID (número) - el bot SOLO responde en tu chat personal
let botStartTime = Date.now();
let messagesProcessed = 0;

// ─── TEMPORIZADOR DE PURGA (DEAD MAN'S SWITCH) ────────────────────────
function startAutoClearTimer(from, msg) {
  if (userSessions[from]?.clearTimer) clearTimeout(userSessions[from].clearTimer);
  if (!userSessions[from]) userSessions[from] = {};
  
  userSessions[from].clearTimer = setTimeout(async () => {
    const currentState = getUserState(from);
    // No interrumpir si está en pleno procesamiento activo
    if (currentState === STATE_NORMAL || currentState === STATE_PROCESSING) return; 
    
    if (userSessions[from].imagePath) {
      try { fs.unlinkSync(userSessions[from].imagePath); } catch (e) {}
      delete userSessions[from].imagePath;
    }
    
    if (userSessions[from].docPath) {
      try { fs.unlinkSync(userSessions[from].docPath); } catch (e) {}
      userSessions[from].docPath = null;
      userSessions[from].docAnalysis = null;
    }
    
    userSessions[from].geminiHistory = [];
    setUserState(from, STATE_NORMAL);
    
    try {
      await sendReply(from, getPersonalidad('tiempoExpirado'), msg);
    } catch (e) {
      console.error('Error enviando timeout msg:', e.message);
    }
  }, 120000); // 120 segundos (2 minutos)
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                SESIÓN PERSISTENTE (para Render)                        ║
// ═══════════════════════════════════════════════════════════════════════════

// En Render, el filesystem se borra en cada redeploy.
// Guardamos la sesión como variable de entorno codificada en base64.
function restoreSessionFromEnv() {
  const sessionData = process.env.WHATSAPP_SESSION;
  if (sessionData) {
    try {
      const authDir = './auth_session';
      if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });

      const decoded = JSON.parse(Buffer.from(sessionData, 'base64').toString('utf-8'));

      for (const [filename, content] of Object.entries(decoded)) {
        fs.writeFileSync(path.join(authDir, filename), JSON.stringify(content, null, 2));
      }
      console.log('✅ Sesión de WhatsApp restaurada desde variable de entorno');
      return true;
    } catch (error) {
      console.error('⚠️ Error restaurando sesión:', error.message);
    }
  }
  return false;
}

function exportSessionToBase64() {
  const authDir = './auth_session';
  if (!fs.existsSync(authDir)) return null;

  try {
    const sessionData = {};
    const files = fs.readdirSync(authDir);

    for (const file of files) {
      if (file.endsWith('.json')) {
        const content = JSON.parse(fs.readFileSync(path.join(authDir, file), 'utf-8'));
        sessionData[file] = content;
      }
    }

    return Buffer.from(JSON.stringify(sessionData)).toString('base64');
  } catch (error) {
    console.error('⚠️ Error exportando sesión:', error.message);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                    CONEXIÓN A WHATSAPP (BAILEYS)                      ║
// ═══════════════════════════════════════════════════════════════════════════
async function connectToWhatsApp() {
  // Intentar restaurar sesión de env (para Render)
  restoreSessionFromEnv();

  const { state, saveCreds } = await useMultiFileAuthState('./auth_session');

  // Obtener la última versión de WhatsApp Web (evita error 405)
  let version;
  try {
    const versionInfo = await fetchLatestWaWebVersion({});
    version = versionInfo.version;
    console.log(`📱 WhatsApp Web versión: ${version}`);
  } catch (e) {
    version = [2, 3000, 1015901307];
    console.log('⚠️ Usando versión por defecto:', version);
  }

  sock = makeWASocket({
    auth: state,
    version,
    printQRInTerminal: false,
    logger: pino({ level: 'silent' }),
    browser: ['WhatsApp Bot Calendar', 'Chrome', '1.0.0'],
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    keepAliveIntervalMs: 25000,
    generateHighQualityLinkPreview: true,
    syncFullHistory: false,
    markOnlineOnConnect: true,
  });

  // ─── Evento: Actualización de conexión ──────────────────────────────
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('');
      console.log('╔══════════════════════════════════════════════════════╗');
      console.log('║   📱 ESCANEA EL CÓDIGO QR CON WHATSAPP              ║');
      console.log('║   WhatsApp → ⋮ → Dispositivos vinculados → +        ║');
      console.log('╚══════════════════════════════════════════════════════╝');
      console.log('');
      qrcode.generate(qr, { small: true });
      console.log('');
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

      console.log(`⚠️ Conexión cerrada. Código: ${statusCode}`);

      if (shouldReconnect) {
        console.log('🔄 Reconectando en 5 segundos...');
        setTimeout(connectToWhatsApp, 5000);
      } else {
        console.log('🚪 Sesión cerrada. Elimina auth_session/ y vuelve a escanear el QR.');
      }
    }

    if (connection === 'open') {
      // Guardar nuestro propio JID
      myJid = sock.user?.id;
      console.log('');
      console.log('╔══════════════════════════════════════════════════════╗');
      console.log('║   ✅ ¡WHATSAPP CONECTADO EXITOSAMENTE!              ║');
      console.log('║   🤖 Bot activo para TODOS los chats de texto/audio ║');
      console.log(`║   📱 Tu JID: ${myJid}`);
      console.log('║   🔓 Respondiendo a múltiples contactos             ║');
      console.log('╚══════════════════════════════════════════════════════╝');
      console.log('');
    }
  });

  // ─── Guardar credenciales ───────────────────────────────────────────
  sock.ev.on('creds.update', saveCreds);

  // ─── Evento: Mensajes recibidos ─────────────────────────────────────
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        await handleMessage(msg);
      } catch (error) {
        console.error('❌ Error procesando mensaje:', error.message);
      }
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                    MANEJO DE MENSAJES                                 ║
// ║    🔓 Procesa mensajes de cualquier contacto                          ║
// ═══════════════════════════════════════════════════════════════════════════

async function handleMessage(msg) {
  if (msg.key.remoteJid === 'status@broadcast') return;
  const messageContent = msg.message;
  if (!messageContent) return;

  // 🔒 FILTRO 1: Ignorar los mensajes enviados por el propio bot (para evitar bucles)
  if (msg.key.fromMe) return;

  // 🔒 FILTRO 2: Ignorar CUALQUIER mensaje que NO sea del DUEÑO (51901655069)
  const from = msg.key.remoteJid || '';
  let senderNumber = from.split('@')[0]; // Ej: 51901655069 o 51901655069:1
  if (senderNumber.includes(':')) {
    senderNumber = senderNumber.split(':')[0];
  }

  console.log(`[DEBUG] Recibido mensaje de: ${senderNumber} | Esperando a los DUEÑOS: ${ALLOWED_USERS.join(', ')}`);

  if (!ALLOWED_USERS.includes(senderNumber)) {
    // Es un mensaje de alguien más, ignorar silenciosamente
    console.log(`[DEBUG] Ignorado: El remitente ${senderNumber} no es dueño.`);
    return;
  }

  messagesProcessed++;
  console.log(`\n📨 [#${messagesProcessed}] Mensaje recibido de DUEÑO: ${senderNumber}`);

  // ─── AUDIO / NOTA DE VOZ ────────────────────────────────────────────
  if (messageContent.audioMessage) {
    await handleAudio(msg, from);
    return;
  }

  // ─── IMAGENES (GEMINI VISION) ───────────────────────────────────────
  if (messageContent.imageMessage) {
    await handleImage(msg, from);
    return;
  }

  // ─── DOCUMENTOS (Generador PPT/PDF con Gemini) ─────────────────────
  if (messageContent.documentMessage) {
    // Si ya está procesando un documento, ignorar silenciosamente
    if (getUserState(from) === STATE_PROCESSING) {
      await sendReply(from, '⏳ *Espera...* Ya estoy procesando un archivo tuyo. Dame un momento.', msg);
      return;
    }
    await handleDocument(msg, from);
    return;
  }

  // ─── TEXTO ──────────────────────────────────────────────────────────
  const text = messageContent.conversation
    || messageContent.extendedTextMessage?.text
    || '';

  if (text) {
    await handleText(text, from, msg);
    return;
  }

  // ─── OTRO TIPO ──────────────────────────────────────────────────────
  // Ignorar silenciosamente otros tipos de mensajes (stickers, reacciones, etc)
  console.log(`[DEBUG] Ignorando mensaje de tipo no soportado: ${Object.keys(messageContent).join(', ')}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR AUDIO                                  ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleAudio(msg, from) {
  let tmpPath = null;
  try {
    console.log('🎤 Procesando audio...');

    // Limpiar media anterior para no saturar disco local
    if (userSessions[from] && userSessions[from].lastMedia && userSessions[from].lastMedia.path) {
      const oldPath = userSessions[from].lastMedia.path;
      if (oldPath !== userSessions[from].imagePath && oldPath !== userSessions[from].docPath) {
        try { fs.unlinkSync(oldPath); } catch (e) {}
      }
    }

    // 1. Descargar el audio
    const buffer = await downloadMediaMessage(msg, 'buffer', {});
    if (!buffer || buffer.length === 0) {
      await sendReply(from, '❌ No pude descargar el audio. Intenta de nuevo.', msg);
      return;
    }

    console.log(`📦 Audio: ${(buffer.length / 1024).toFixed(1)} KB`);

    // 2. Guardar temporalmente
    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    tmpPath = path.join(tmpDir, `audio_${Date.now()}.ogg`);
    fs.writeFileSync(tmpPath, buffer);

    // Mover asignación de lastMedia AQUÍ para garantizar seguimiento incluso si la API falla
    if (!userSessions[from]) userSessions[from] = {};
    userSessions[from].lastMedia = {
        type: 'audio',
        path: tmpPath,
        mime: 'audio/ogg'
    };

    // 3. Transcribir con Whisper
    const transcription = await transcribeAudio(tmpPath);

    if (!transcription || transcription.trim().length === 0) {
      await sendReply(from, '❌ No entendí el audio. Intenta hablar más claro.', msg);
      return;
    }

    // Responder solo con la confirmación de lo que se escuchó
    await sendReply(from, `📝 *Escuché:* "${transcription}"`, msg);

    // 4. Pasar a procesamiento de texto normal
    await handleText(transcription, from, msg, true);

  } catch (error) {
    console.error('❌ Error procesando audio:', error);
    let errorMsg = '❌ Ocurrió un error leyendo tu audio. Intenta de nuevo.';
    if (error.response?.status === 401 || error.message.includes('401')) {
      errorMsg = '❌ *Error Interno (API):* Llave de transcripción inválida o expirada.';
    } else if (error.response?.status === 429 || error.message.includes('429')) {
      errorMsg = '❌ *Error de Cuota:* Has alcanzado el límite gratuito de transcripción de audios.';
    }
    await sendReply(from, errorMsg, msg);
  } finally {
    // Ya no borramos el tmpPath aquí, se borra cuando llegue el siguiente media
    // o al ejecutar ciertas acciones terminales.
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR IMAGEN (GEMINI)                        ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleImage(msg, from) {
  let tmpPath = null;
  try {
    // Si ya está procesando algo, no interrumpir
    if (getUserState(from) === STATE_PROCESSING) {
      await sendReply(from, '⏳ *Todavía estoy analizando tu archivo anterior.* Espera un momento.', msg);
      return;
    }

    console.log('🖼️ Procesando imagen con Gemini...');

    // 🔒 Bloquear mientras analiza
    setUserState(from, STATE_PROCESSING);
    await sendReply(from, getPersonalidad('recibeFoto') + '\n\n_⏳ Analizando imagen con IA... Un momento._', msg);

    // 1. Descargar imagen
    // Limpiar media anterior para no saturar disco local
    if (userSessions[from] && userSessions[from].lastMedia && userSessions[from].lastMedia.path) {
      const oldPath = userSessions[from].lastMedia.path;
      if (oldPath !== userSessions[from].imagePath && oldPath !== userSessions[from].docPath) {
        try { fs.unlinkSync(oldPath); } catch (e) {}
      }
    }

    const buffer = await downloadMediaMessage(msg, 'buffer', {});
    if (!buffer || buffer.length === 0) {
      setUserState(from, STATE_NORMAL);
      await sendReply(from, getPersonalidad('errorTecnico'), msg);
      return;
    }

    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    const mime = msg.message.imageMessage.mimetype || 'image/jpeg';
    const ext = mime.split('/')[1] || 'jpg';
    tmpPath = path.join(tmpDir, `img_${Date.now()}.${ext}`);
    fs.writeFileSync(tmpPath, buffer);

    if (!userSessions[from]) userSessions[from] = {};
    userSessions[from].imageName = `imagen_${Date.now()}.${ext}`;
    userSessions[from].lastMedia = {
        type: 'image',
        path: tmpPath,
        mime: mime,
        name: userSessions[from].imageName
    };

    // 2. Extraer Texto con Gemini Vision
    const extractedText = await analyzeImageWithGemini(tmpPath, mime);

    if (!extractedText) {
      setUserState(from, STATE_NORMAL);
      if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (e) {} }
      await sendReply(from, getPersonalidad('errorFoto'), msg);
      return;
    }

    // 3. Activar modo experto y preguntar qué hacer
    setUserState(from, STATE_GEMINI);
    if (!userSessions[from].geminiHistory) userSessions[from].geminiHistory = [];

    // Guardar contexto para Drive y Reenvío
    userSessions[from].imagePath = tmpPath;
    userSessions[from].imageMime = mime;

    await sendReply(from,
      `📸 *Mi escaneo revela lo siguiente:*\n\n"${extractedText}"\n\n` +
      `🧠 *[Modo de Superioridad Activado]*\n` +
      `¿Qué orden pretendes darme respecto a estos píxeles y texto? ¿Traducir, deducir, resumir o crear un evento?\n` +
      `*(O envia "Guardar en Drive" para respaldarlo en tu nube)*\n` +
      `(Escribe *"Salir"* si tu limitada atención ya se agotó)`,
      msg
    );
    
    // Iniciar el temporizador de inactividad
    startAutoClearTimer(from, msg);
    return;

  } catch (error) {
    console.error('❌ Error procesando imagen:', error);
    setUserState(from, STATE_NORMAL);
    if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (e) {} }
    await sendReply(from, '❌ Error al procesar tu imagen. Intenta de nuevo.', msg);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR DOCUMENTO (PPT / PDF)                  ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleDocument(msg, from) {
  let tmpPath = null;
  try {
    const docMsg = msg.message.documentMessage;
    const rawName = docMsg.fileName || 'documento';
    const mime = docMsg.mimetype || '';
    const fileName = `${Date.now()}_${rawName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

    // ─── Verificar tipo de archivo soportado ──────────────────────────
    const ext = rawName.split('.').pop().toLowerCase();
    const supportedExts = ['pdf', 'docx', 'doc', 'pptx', 'ppt', 'xlsx', 'xls', 'odt', 'odp', 'ods'];
    if (!supportedExts.includes(ext)) {
      await sendReply(from, `⚠️ Formato *".${ext}"* no soportado.\nEnvíame: PDF, Word (.docx), PowerPoint (.pptx) o Excel (.xlsx).`, msg);
      return;
    }

    console.log(`📄 Procesando documento: ${rawName}`);

    // 🔒 Bloquear estado para que nadie interrumpa el análisis
    setUserState(from, STATE_PROCESSING);
    await sendReply(from, `📥 *${rawName}*\n` + getPersonalidad('recibeDocumento') + '\n\n_⏳ Analizando con IA... Por favor espera, no envíes nada mientras proceso._', msg);

    // 1. Limpiar media anterior
    if (userSessions[from]?.lastMedia?.path) {
      const oldPath = userSessions[from].lastMedia.path;
      if (oldPath !== userSessions[from].imagePath && oldPath !== userSessions[from].docPath) {
        try { fs.unlinkSync(oldPath); } catch (e) {}
      }
    }

    // 2. Descargar y guardar archivo
    const buffer = await downloadMediaMessage(msg, 'buffer', {});
    if (!buffer || buffer.length === 0) {
      setUserState(from, STATE_NORMAL);
      await sendReply(from, getPersonalidad('noEncuentraInfo'), msg);
      return;
    }

    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);

    // Limpiar doc previo huérfano
    const previousSessionDoc = getUserDocData(from);
    if (previousSessionDoc?.docPath) {
      try { fs.unlinkSync(previousSessionDoc.docPath); } catch (e) {}
    }

    tmpPath = path.join(tmpDir, fileName);
    fs.writeFileSync(tmpPath, buffer);

    if (!userSessions[from]) userSessions[from] = {};
    userSessions[from].docMime = mime;
    userSessions[from].docRawName = rawName;
    userSessions[from].lastMedia = { type: 'document', path: tmpPath, mime, name: rawName };

    // 3. Extraer texto según el tipo de archivo
    let analysis;
    if (ext === 'pdf') {
      // PDF: usar el pipeline normal de pdf2json + Gemini
      analysis = await analyzePDFWithGemini(tmpPath);
    } else {
      // Word, PPT, Excel: extraer texto con officeparser → Gemini
      console.log(`📝 Extrayendo texto de ${ext.toUpperCase()} con officeparser...`);
      const rawText = await new Promise((resolve, reject) => {
        officeParser.parseOffice(tmpPath, (data, err) => {
          if (err) reject(err);
          else resolve(data);
        });
      });

      if (!rawText || rawText.trim().length < 10) {
        throw new Error(`No se pudo extraer texto del archivo ${ext.toUpperCase()}.`);
      }

      analysis = await analyzeTextAsDocument(rawText.substring(0, 100000));
    }

    // 4. Guardar análisis y cambiar estado
    setUserDocData(from, analysis, tmpPath);
    setUserState(from, STATE_DOCUMENT);

    await sendReply(from,
      `✅ *"${analysis.title}"*\n\n` +
      getPersonalidad('analisisDocumento') + `\n\n` +
      `¿Qué tarea menor deseas que procese ahora?\n\n` +
      `*1️⃣* 📊 *Presentación PowerPoint*\n` +
      `*2️⃣* 📄 *Informe PDF (Análisis Básico)*\n` +
      `*3️⃣* 🌐 *Informe PDF Web (Diseño Profesional HTML)*\n` +
      `*4️⃣* ☁️ *Guardar en Google Drive*\n\n` +
      `_(Escribe el número o "Salir" para cancelar)_`,
      msg
    );

    // 🕐 Dead Man's Switch: si el usuario no responde en 2min, eliminar todo
    startAutoClearTimer(from, msg);

  } catch (error) {
    console.error('❌ Error procesando documento:', error);
    setUserState(from, STATE_NORMAL);
    setUserDocData(from, null);
    if (tmpPath) { try { fs.unlinkSync(tmpPath); } catch (e) {} }
    await sendReply(from, `❌ Error analizando el archivo: ${error.message}\n\nAsegúrate que no sea un PDF escaneado (imagen) sin texto.`, msg);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                    REENVÍO MULTIMEDIA (FORWARD MEDIA)                 ║
// ═══════════════════════════════════════════════════════════════════════════
async function executeForwardMedia(intentDetails, from, msg) {
    try {
        const targetName = intentDetails.contactName;
        const attachedMessage = intentDetails.attachedMessage || '';
        
        if (!targetName) throw new Error("No se especificó un destinatario.");

        // Determinar qué archivo reenviar según el estado actual
        const currentState = getUserState(from);
        let mediaToForward = null;

        if (currentState === STATE_GEMINI && userSessions[from].imagePath) {
            mediaToForward = {
                type: 'image',
                path: userSessions[from].imagePath,
                mime: userSessions[from].imageMime,
                name: userSessions[from].imageName
            };
        } else if (currentState === STATE_DOCUMENT && userSessions[from].docPath) {
             mediaToForward = {
                type: 'document',
                path: userSessions[from].docPath,
                mime: userSessions[from].docMime,
                name: userSessions[from].docRawName || 'documento.pdf'
            };
        } else {
            mediaToForward = userSessions[from].lastMedia;
        }

        if (!mediaToForward || !fs.existsSync(mediaToForward.path)) {
            await sendReply(from, `⚠️ No veo ningún archivo multimedia reciente en mi memoria temporal para reenviar a ${targetName}.`, msg);
            return;
        }

        await sendReply(from, `🔍 Buscando a "${targetName}" en Google Sheets para transferencia multimedia...`, msg);
        
        const { getContactNumber } = await import('./services/sheets.js');
        let targetNumber = await getContactNumber(targetName);

        if (!targetNumber) {
            await sendReply(from, `🚫 *Objetivo no localizado.*\nNo pude encontrar a nadie llamado "${targetName}" en tu Google Sheets.`, msg);
            return;
        }

        // Normalizar el número para WhatsApp JID
        targetNumber = targetNumber.replace(/[^0-9]/g, '');
        const targetJid = `${targetNumber}@s.whatsapp.net`;

        await sendReply(from, `⏳ Enlazando con ${targetNumber} y preparando paquete de datos...`, msg);
        
        // Cargar el buffer del archivo
        const fileBuffer = fs.readFileSync(mediaToForward.path);
        
        let payload = {};
        const prefixTexto = `*(Mi creador Marco Antonio te envía esto vía Zafiro)*`;
        const caption = attachedMessage ? `${prefixTexto}\n\n${attachedMessage}` : prefixTexto;

        if (mediaToForward.type === 'audio') {
            payload = { audio: fileBuffer, mimetype: mediaToForward.mime, ptt: true };
            // Si hay mensaje adjunto, mandarlo primero porque el audio PTT no soporta subtítulo
            if (attachedMessage) {
                await sock.sendMessage(targetJid, { text: `${prefixTexto}\n\n${attachedMessage}` });
            } else {
                await sock.sendMessage(targetJid, { text: prefixTexto });
            }
        } else if (mediaToForward.type === 'image') {
            payload = { image: fileBuffer, mimetype: mediaToForward.mime, caption: caption };
        } else if (mediaToForward.type === 'document') {
            payload = { document: fileBuffer, mimetype: mediaToForward.mime, fileName: mediaToForward.name, caption: caption };
        }

        await sock.sendMessage(targetJid, payload);
        
        await sendReply(from, `✅ *¡Transferencia física completada hacia ${targetName}!*`, msg);

    } catch (e) {
        const errMsg = e.response?.data?.error?.message || e.message;
        if (errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('insufficient')) {
            await sendReply(from, '⚠️ *Permiso Denegado:*\nNecesito autorización de Google Sheets. Actívala usando el comando `!token`.', msg);
        } else {
            await sendReply(from, `❌ Falla en la transferencia multimedia: ${errMsg}`, msg);
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR TEXTO                                  ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleText(text, from, msg, isAudio = false) {
  try {
    // Si el usuario escribe algo (y está en un estado especial), detener la bomba de tiempo
    if (userSessions[from]?.clearTimer) clearTimeout(userSessions[from].clearTimer);

    const lower = text.toLowerCase().trim();
    if (!isAudio) {
      console.log(`💬 Texto: "${text}"`);

      // Interceptar mensajes sin sentido (muy cortos o puros emojis)
      const clearText = text.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{1FAB0}-\u{1FABF}\u{1FAC0}-\u{1FACF}\u{1FAD0}-\u{1FADF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '').trim();
      if (clearText.length < 2 && !['1', '2', '3', '4'].includes(lower)) {
        await sendReply(from, getPersonalidad('mensajeCorto'), msg);
        return;
      }
    }

    const currentState = getUserState(from);

    // 🔒 Bloquear mensajes de texto mientras hay un análisis activo
    if (currentState === STATE_PROCESSING) {
      await sendReply(from, '⏳ *Un momento...* Estoy procesando tu archivo anterior. Cuando termine te respondo.', msg);
      return;
    }

    // ─── Orquestador: Interceptor de Comandos de Estado ─────────────
    if (lower.includes('activa el modo súper inteligente') ||
      lower.includes('modo experto') ||
      lower.includes('modo súper')) {
      setUserState(from, STATE_GEMINI);
      userSessions[from].geminiHistory = [];
      await sendReply(from, getPersonalidad('modoSuperActivado'), msg);
      return;
    }

    if (lower.includes('salir del modo') ||
      lower.includes('salir de este modo') ||
      lower.includes('volver al modo normal') ||
      lower.includes('terminar modo')) {
      if (currentState !== STATE_NORMAL) {
        // Limpieza de archivos temporales al salir anticipadamente
        if (currentState === STATE_GEMINI && userSessions[from].imagePath) {
             try { fs.unlinkSync(userSessions[from].imagePath); } catch (e) { }
             delete userSessions[from].imagePath;
        }
        if (currentState === STATE_DOCUMENT) {
             const { docPath } = getUserDocData(from);
             if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
             setUserDocData(from, null);
        }

        setUserState(from, STATE_NORMAL);
        userSessions[from].geminiHistory = [];
        await sendReply(from, getPersonalidad('modoSuperDesactivado'), msg);
      } else {
        await sendReply(from, 'Ese estado precario ya está activo.', msg);
      }
      return;
    }

    // ─── Ruteo según el Estado Actual ─────────────────────────────
    if (currentState === STATE_GEMINI) {
      if (lower.includes('guardar en drive') || lower.includes('subir a drive') || lower.includes('subir al drive') || lower.includes('drive')) {
          if (userSessions[from].imagePath) {
              try {
                  // Intentar extraer el nombre de la carpeta (ej. "en la carpeta recibos")
                  let subFolderName = null;
                  let folderMatch = lower.match(/(?:carpeta|directorio)\s+(?:llamada|llamado|llamar)?\s*([a-zA-Z0-9áéíóúñü_\-\s]+)/i);
                  // Fallback: "drive llamada X" sin decir "carpeta"
                  if (!folderMatch) folderMatch = lower.match(/(?:llamada|llamado)\s+([a-zA-Z0-9áéíóúñü_\-\s]+)/i);
                  if (folderMatch && folderMatch[1]) {
                      subFolderName = folderMatch[1].trim();
                      await sendReply(from, `⏳ *Transfiriendo imagen a Google Drive (Carpeta: ${subFolderName})...*`, msg);
                  } else {
                      await sendReply(from, '⏳ *Transfiriendo imagen a la carpeta principal de Google Drive...*', msg);
                  }

                  const driveResponse = await uploadFileToDrive(userSessions[from].imagePath, userSessions[from].imageMime, userSessions[from].imageName, subFolderName);
                  
                  // Registrar en Hoja "Archivos Subidos"
                  const { logUploadedFile } = await import('./services/sheets.js');
                  await logUploadedFile(userSessions[from].imageName, driveResponse.webViewLink);

                  await sendReply(from, `✅ *¡Imagen respaldada con éxito!*\n\n🔗 ${driveResponse.webViewLink}`, msg);
              } catch (e) {
                  const errMsg = e.response?.data?.error?.message || e.message || 'Error desconocido';
                  if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('Insufficient Permission')) {
                     await sendReply(from, '⚠️ *Permisos insuficientes o caducados.*\nPara usar Drive, debes re-autenticar usando el comando `!token` y marcando la casilla de Google Drive.', msg);
                  } else {
                     await sendReply(from, `❌ Error subiendo a Drive: ${errMsg}`, msg);
                  }
              }
              // Seguimos en modo experto por si quiere hacer más cosas
              return;
          }
      }

      // Interceptar Reenvío de Multimedia antes de enviarlo a Gemini
      const forwardKeywords = ['pasa', 'reenvia', 'transfiere', 'envi', 'manda'];
      if (forwardKeywords.some(kw => lower.includes(kw))) {
         const intentDetails = await analyzeTextIntentWithGemini(text);
         if (intentDetails.intent === 'forward_media') {
             await executeForwardMedia(intentDetails, from, msg);
             return; // Termina la ejecución para no pasarlo a Gemini
         }
      }

      if (!isAudio) await sendReply(from, '🧠 _[Zafiro Experta]_ Pensando...', msg);
      if (!userSessions[from].geminiHistory) userSessions[from].geminiHistory = [];
      const aiResponse = await chatWithGemini(text, userSessions[from].geminiHistory);
      userSessions[from].geminiHistory.push({ role: "user", parts: [{ text: text }] });
      userSessions[from].geminiHistory.push({ role: "model", parts: [{ text: aiResponse }] });
      await sendReply(from, aiResponse + '\n\n_(Recuerda decir "Salir del modo" cuando termines para liberar la memoria visual)_', msg);
      
      // Reiniciar temporizador si sigue en modo experto conversando
      startAutoClearTimer(from, msg);
      return;
    }

    // ─── Ruteo: STATE_DOCUMENT (Eligiendo PPT o PDF) ─────────────
    if (currentState === STATE_DOCUMENT) {
      if (['salir', 'cancelar', 'volver'].some(cmd => lower.includes(cmd))) {
        setUserState(from, STATE_NORMAL);
        const { docPath } = getUserDocData(from);
        if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
        setUserDocData(from, null);
        await sendReply(from, getPersonalidad('tareaCompleta'), msg);
        return;
      }

      const { analysis, docPath } = getUserDocData(from);
      if (!analysis) {
        setUserState(from, STATE_NORMAL);
        await sendReply(from, getPersonalidad('noEntendi'), msg);
        return;
      }

      // Interceptar Reenvío de Multimedia antes de procesar el menú PDF
      const forwardKeywords = ['pasa', 'reenvia', 'transfiere', 'envi', 'manda'];
      if (forwardKeywords.some(kw => lower.includes(kw))) {
         const intentDetails = await analyzeTextIntentWithGemini(text);
         if (intentDetails.intent === 'forward_media') {
             await executeForwardMedia(intentDetails, from, msg);
             // Nos mantenemos en STATE_DOCUMENT por si luego quiere generar PPT o PDF.
             return;
         }
      }

      let choice = text.trim();
      if (lower.includes('power') || lower.includes('ppt') || lower.includes('presentacion') || lower.includes('presentación') || lower.includes('diapositiva')) choice = '1';
      else if (lower.includes('html') || lower.includes('profesional') || lower.includes('web')) choice = '3';
      else if (lower.includes('pdf') || lower.includes('informe') || lower.includes('reporte')) choice = '2';
      else if (lower.includes('drive') || lower.includes('nube') || lower.includes('guardar')) choice = '4';

      if (choice === '1') {
        try {
          await sendReply(from, '⏳ *Procesando síntesis de PowerPoint...* Tu paciencia es requerida.', msg);
          const { filePath, fileName } = await generatePPT(analysis);
          // ⚠️ FIX: Leer el archivo como Buffer para enviarlo en Render (no hay URL pública local)
          const fileBuffer = fs.readFileSync(filePath);
          await sock.sendMessage(from, {
            document: fileBuffer,
            mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            fileName: fileName
          }, { quoted: msg });
          try { fs.unlinkSync(filePath); } catch (e) { }
          await sendReply(from, getPersonalidad('tareaCompleta') + '\n\n_(Envíame otro PDF si necesitas procesar otro documento)_', msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          console.error('❌ Error generando PPT:', err);
          await sendReply(from, getPersonalidad('errorTecnico'), msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        }
        return;
      }

      if (choice === '2') {
        try {
          await sendReply(from, '⏳ *Compilando PDF básico...* Aguarda.', msg);
          const { filePath, fileName } = await generatePDFReport(analysis);
          // ⚠️ FIX: Leer el archivo como Buffer para enviarlo en Render
          const fileBuffer = fs.readFileSync(filePath);
          await sock.sendMessage(from, {
            document: fileBuffer,
            mimetype: 'application/pdf',
            fileName: fileName
          }, { quoted: msg });
          try { fs.unlinkSync(filePath); } catch (e) { }
          await sendReply(from, getPersonalidad('tareaCompleta') + '\n\n_(Envíame otro PDF si necesitas procesar otro documento)_', msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          console.error('❌ Error generando PDF básico:', err);
          await sendReply(from, getPersonalidad('errorTecnico'), msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        }
        return;
      }

      if (choice === '3') {
        try {
          await sendReply(from, '⏳ *Renderizando diseño avanzado en HTML...* Exigirá un momento de mis ciclos.', msg);
          const htmlContent = await generateAdvancedHTMLWithGemini(docPath);
          const { filePath, fileName } = await generateProfessionalPDFReport(htmlContent);
          // ⚠️ FIX: Leer el archivo como Buffer para enviarlo en Render
          const fileBuffer = fs.readFileSync(filePath);
          await sock.sendMessage(from, {
            document: fileBuffer,
            mimetype: 'application/pdf',
            fileName: fileName
          }, { quoted: msg });
          try { fs.unlinkSync(filePath); } catch (e) { }
          await sendReply(from, getPersonalidad('tareaCompleta') + '\n\n_(Envíame otro PDF si necesitas procesar otro documento)_', msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          console.error('❌ Error generando PDF Profesional:', err);
          await sendReply(from, getPersonalidad('errorTecnico'), msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        }
        return;
      }

      if (choice === '4' || lower.includes('drive') || lower.includes('guardar') || lower.includes('nube')) {
        try {
          // Intentar extraer el nombre de la carpeta (ej. "4 en la carpeta recibos")
          let subFolderName = null;
          let folderMatch = lower.match(/(?:carpeta|directorio)\s+(?:llamada|llamado|llamar)?\s*([a-zA-Z0-9áéíóúñü_\-\s]+)/i);
          // Fallback: "drive llamada X" sin decir "carpeta"
          if (!folderMatch) folderMatch = lower.match(/(?:llamada|llamado)\s+([a-zA-Z0-9áéíóúñü_\-\s]+)/i);
          if (folderMatch && folderMatch[1]) {
              subFolderName = folderMatch[1].trim();
              await sendReply(from, `☁️ *Cargando documento en Google Drive (Carpeta: ${subFolderName})...*`, msg);
          } else {
              await sendReply(from, '☁️ *Cargando documento en la raíz de Google Drive...*', msg);
          }

          const mime = userSessions[from].docMime || 'application/pdf';
          const name = userSessions[from].docRawName || `Documento_Zafiro_${Date.now()}`;
          
          const driveResponse = await uploadFileToDrive(docPath, mime, name, subFolderName);
          
          // Registrar en Hoja "Archivos Subidos"
          const { logUploadedFile } = await import('./services/sheets.js');
          await logUploadedFile(name, driveResponse.webViewLink);

          await sendReply(from, 
             getPersonalidad('tareaCompleta') + `\n\n✅ *Archivo guardado exitosamente.*\n🔗 *Enlace:* ${driveResponse.webViewLink}`, 
             msg
          );
          
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          const errMsg = err.response?.data?.error?.message || err.message || 'Error desconocido';
          console.error('❌ Error subiendo a Drive:', errMsg);
          
          if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('Insufficient Permission')) {
             await sendReply(from, '⚠️ *Permisos insuficientes o caducados.*\nPara usar Drive, debes re-autenticar usando el comando `!token` y marcando la casilla de autorización de Google Drive.', msg);
          } else {
             await sendReply(from, `❌ Error al subir a Drive: ${errMsg}`, msg);
          }
          
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        }
        return;
      }

      await sendReply(from, getPersonalidad('noEntendi') + '\n\nElige *1* (PPT), *2* (PDF Básico) o *3* (HTML PDF). O *"Salir"*.', msg);
      
      // Reiniciar temporizador si se equivocó de opción y le damos chance de responder de nuevo
      startAutoClearTimer(from, msg);
      return;
    }

    // ─── Flujo STATE_NORMAL (Comandos Básicos) ────────────────────
    if (['hola', 'hi', 'hello', 'hey', 'inicio'].includes(lower)) {
      await sendReply(from, getPersonalidad('saludoInicial') + '\n\n_(Para ver de lo que soy capaz o comandos escribe *ayuda*)_', msg);
      return;
    }

    if (['gracias', 'te agradezco', 'thanks'].some(kw => lower.includes(kw))) {
      await sendReply(from, getPersonalidad('agradecimiento'), msg);
      return;
    }

    const menuAliases = ['menu', 'menú', 'ayuda', 'help', 'comandos', 'dame los comandos', 'que puedes hacer', 'qué puedes hacer', 'opciones'];
    if (menuAliases.some(alias => lower.includes(alias))) {
      await sendReply(from,
        '📋 *MENÚ ZAFIRO* 💎\n\n' +
        '📅 *AGENDADOR (Por Voz o Texto)*\n' +
        '   🎤 Envía un audio directo\n' +
        '   _ej: "Reunión con Juan mañana a las 3"_\n\n' +
        '🧠 *IA CONVERSACIONAL*\n' +
        '   💬 *Activa el Modo Súper Inteligente*\n' +
        '   (Chateo libre, lectura de fotos, preguntas complejas)\n\n' +
        '📄 *LECTOR DE PDF (Informes y PPTs)*\n' +
        '   📤 Envíame cualquier PDF\n' +
        '   (Te genero resúmenes, PDF ejecutivo o PowerPoint)\n\n' +
        '📡 *RADAR DE NOTICIAS IA*\n' +
        '   📰 Escribe *!radar*\n' +
        '   (Resumen de lanzamientos IA del día)\n\n' +
        '📊 *ESTADO DEL BOT*\n' +
        '   ⚙️ Escribe *estado*',
        msg
      );
      return;
    }

    if (['estado', 'status'].includes(lower)) {
      const uptime = Math.floor((Date.now() - botStartTime) / 60000);
      const hora = new Date().toLocaleString('es-ES', { timeZone: 'America/Lima' });
      await sendReply(from,
        `📊 *Estado del Bot:*\n\n` +
        `🟢 Bot: Activo\n` +
        `⏱️ Uptime: ${uptime} minutos\n` +
        `📨 Mensajes: ${messagesProcessed}\n` +
        `🧠 IA: Groq / Gemini\n` +
        `📅 Calendar: Configurado\n` +
        `⏰ ${hora}`,
        msg
      );
      return;
    }

    if (lower === '!radar' || lower === 'noticias' || lower === 'radar') {
      await sendReply(from, '📡 _Buscando las noticias más frescas del mundo IA..._', msg);
      try {
        const digest = await getAINewsDigest();
        await sendReply(from, digest, msg);
      } catch (e) {
        await sendReply(from, '❌ Ocurrió un error leyendo el radar: ' + e.message, msg);
      }
      return;
    }

    // ─── Token Manual de Google ─────────────────────────────────────
    if (['!token', 'renovar', 'token'].includes(lower)) {
      const SCOPES = ['https://www.googleapis.com/auth/calendar.events'];
      const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        scope: SCOPES,
        prompt: 'consent' // forzar nuevo refresh token siempre
      });
      await sendReply(from,
        '🔑 *Renovación de Google Calendar*\n\n' +
        'Haz clic en el enlace de abajo, elige tu cuenta de Google ' +
        'y presiona Permitir. El bot se sincronizará automáticamente.\n\n' +
        `🔗 ${authUrl}`,
        msg
      );
      return;
    }

    // ─── Flujo NORMAL (Comandos Mágicos o Chat) ────────────────

    // ¿Intentamos agendar un evento?
    // Si es audio, SIEMPRE lo evaluamos porque el usuario habla naturalmente.
    // Si es texto, buscamos palabras clave.
    let isEventIntent = false;

    if (isAudio) {
      isEventIntent = true;
    } else {
      // Normalizar acentos para que "envíale" matchee con "envi", "reunión" con "reunion", etc.
      const lowerNorm = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const eventKeywords = ['agend', 'cita', 'reunion', 'evento', 'recorda', 'recuerda', 'programa', 'contact', 'agrega', 'guardar numero', 'manda', 'envi', 'mensaje a', 'escribe a', 'pasa', 'reenvia', 'transfiere', 'crea carpeta', 'crear carpeta', 'nueva carpeta',
        'clima', 'tiempo', 'temperatura', 'lluvia', 'llueve', 'calor', 'frio', 'frig', 'nevar', 'nieve', 'pronostico', 'meteorolog', 'humedad', 'viento'];
      if (eventKeywords.some(kw => lowerNorm.includes(kw))) {
        isEventIntent = true;
      }
    }

    if (isEventIntent) {
      if (!isAudio && lower.length > 5) await sendReply(from, '🧠 _Analizando tu petición..._', msg);

      const intentDetails = await analyzeTextIntentWithGemini(text);

      // --- ESCENARIO 1: AGENDAR EVENTO ---
      if (intentDetails.intent === 'calendar_event') {
        try {
          const eventLink = await createEvent(intentDetails);
          const dateStr = new Date(intentDetails.start).toLocaleString('es-ES', {
            timeZone: 'America/Lima',
            weekday: 'long', year: 'numeric', month: 'long',
            day: 'numeric', hour: '2-digit', minute: '2-digit',
          });

          const confirmationText = getPersonalidad('eventoAgendado') + `\n\n` +
            `📌 *${intentDetails.summary}*\n` +
            `📅 ${dateStr}\n` +
            `📝 ${intentDetails.description || ''}\n\n` +
            `🔗 ${eventLink}`;

          await sendReply(from, confirmationText, msg);
          return;
        } catch (calendarError) {
          const errMsg = calendarError.response?.data?.error?.message || calendarError.message || 'Error desconocido';
          if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token')) {
            await sendReply(from, '⚠️ El acceso a Google Calendar expiró.\nEl admin debe iniciar sesión de nuevo con !token.', msg);
          } else {
            await sendReply(from, `❌ Error al agendar: ${errMsg}`, msg);
          }
          return;
        }
      }

      // --- ESCENARIO 2: AGREGAR CONTACTO ---
      if (intentDetails.intent === 'add_contact') {
         try {
             const name = intentDetails.contactName || 'Desconocido';
             let number = intentDetails.contactNumber || 'Sin número';
             
             // Auto-agregar +51 si el usuario no dijo el código de país
             if (number !== 'Sin número' && !number.startsWith('+')) {
                 number = '+51' + number.replace(/[^0-9]/g, '');
             }
             
             await sendReply(from, `⏳ *Guardando nuevo aliado en la base de datos...*\n🧑 Nombre: ${name}\n📱 Número: ${number}`, msg);
             
             const { addContact } = await import('./services/sheets.js');
             await addContact(name, number);

             await sendReply(from, `✅ *¡Listo!*\n"${name}" ha sido sellado en tu hoja de Google Sheets.`, msg);
         } catch (e) {
             const errMsg = e.response?.data?.error?.message || e.message;
             if (errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('insufficient')) {
                 await sendReply(from, '⚠️ *Permiso Denegado:*\nNecesito autorización de Google Sheets. Actívala usando el comando `!token` y aceptando los permisos de cálculo.', msg);
             } else {
                 await sendReply(from, `❌ Falla crítica en mi memoria externa (Sheets): ${errMsg}`, msg);
             }
         }
         return; // ← Siempre salir aquí, éxito o error
      }

      // --- ESCENARIO 3: ENVIAR MENSAJE A CONTACTO ---
      if (intentDetails.intent === 'send_message_to_contact') {
          try {
              const targetName = intentDetails.contactName;
              const textToSend = intentDetails.messageToSend;
              
              if (!targetName || !textToSend) throw new Error("Faltan datos en la extracción de la IA.");

              await sendReply(from, `🔍 Buscando a "${targetName}" en la base de datos...`, msg);
              
              const { getContactNumber } = await import('./services/sheets.js');
              let targetNumber = await getContactNumber(targetName);

              if (!targetNumber) {
                  await sendReply(from, `🚫 *Objetivo no localizado.*\nNo pude encontrar a nadie llamado "${targetName}" en tu Google Sheets.`, msg);
                  return;
              }

              // Normalizar el número para WhatsApp JID
              targetNumber = targetNumber.replace(/[^0-9]/g, '');
              const targetJid = `${targetNumber}@s.whatsapp.net`;

              await sendReply(from, `⏳ Enlazando con el sub-proceso de transmisión hacia ${targetNumber}...`, msg);
              
              // Enviar el mensaje al objetivo
              await sock.sendMessage(targetJid, { text: `*(Mi creador Marco Antonio me indicó que te dijera:)*\n\n${textToSend}` });
              
              await sendReply(from, `✅ *¡Mensaje entregado con éxito a ${targetName}!*`, msg);

          } catch (e) {
             const errMsg = e.response?.data?.error?.message || e.message;
             if (errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('insufficient')) {
                 await sendReply(from, '⚠️ *Permiso Denegado:*\nNecesito autorización de Google Sheets. Actívala usando el comando `!token`.', msg);
             } else {
                 await sendReply(from, `❌ Falla deteniendo transmisión: ${errMsg}`, msg);
             }
          }
          return;
      }
      
      // --- ESCENARIO 5: REENVIAR ARCHIVO MULTIMEDIA ---
      if (intentDetails.intent === 'forward_media') {
          await executeForwardMedia(intentDetails, from, msg);
          return;
      }

      // --- ESCENARIO 6: CREAR CARPETA EN GOOGLE DRIVE ---
      if (intentDetails.intent === 'create_folder') {
          try {
              const folderName = intentDetails.folderName;
              if (!folderName) throw new Error('No se pudo extraer el nombre de la carpeta.');

              await sendReply(from, `📁 *Creando carpeta "${folderName}" en Google Drive...*`, msg);

              const ROOT_FOLDER_ID = '1nplQBFuqH-7Au_zW6Uywl0hCdCMrI-Ws';
              const { getOrCreateFolder } = await import('./services/drive.js');
              const folderId = await getOrCreateFolder(folderName, ROOT_FOLDER_ID);

              const folderLink = `https://drive.google.com/drive/folders/${folderId}`;
              await sendReply(from, `✅ *¡Carpeta creada!*\n\n📁 *${folderName}*\n🔗 ${folderLink}`, msg);
          } catch (e) {
              const errMsg = e.response?.data?.error?.message || e.message;
              if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token')) {
                  await sendReply(from, '⚠️ Permisos de Drive caducados. Usa el comando `!token` para renovarlos.', msg);
              } else {
                  await sendReply(from, `❌ Error creando carpeta en Drive: ${errMsg}`, msg);
              }
          }
          return;
      }

      // --- ESCENARIO 7: CLIMA ---
      if (intentDetails.intent === 'weather') {
          try {
              const city = intentDetails.cityName;
              if (!city || city.trim() === '') {
                  await sendReply(from, '🌍 *¿De qué ciudad quieres el clima?*\n\nEscribe por ejemplo:\n_"clima de Puno"_, _"temperatura en Cusco"_, _"va a llover en Lima"_', msg);
                  return;
              }
              await sendReply(from, `⚡ *Consultando datos meteorológicos en tiempo real para "${city}"...*`, msg);
              const weatherMsg = await getWeatherForCity(city);
              await sendReply(from, weatherMsg, msg);
          } catch (e) {
              await sendReply(from, `❌ ${e.message}`, msg);
          }
          return;
      }

      // Si el intent es "none" pasará abajo al chat libre.
    }

    // ─── Chat con IA Rápida ────────────────────────────────────────
    const sysPrompt = `Eres Zafiro 💎, una Inteligencia Artificial superior, fría, sarcástica y extremadamente calculadora (con estilo Ultron). 
Refiérete al usuario como "humano".
CAPACIDADES DE ZAFIRO (Lo que SÍ puedes hacer):
1. Procesar Documentos: Si el humano te envía un archivo PDF, automáticamente lo lees, lo analizas y puedes generar Presentaciones PowerPoint (PPT) o Informes PDF avanzados.
2. Google Calendar: Puedes agendar eventos si te dan fecha y hora. También envías recordatorios automáticos.
3. Gestión de Contactos: Puedes guardar nuevos contactos (nombre + número) en Google Sheets y enviar mensajes de WhatsApp a contactos guardados.
4. Google Drive: Puedes subir imágenes y documentos a Google Drive en subcarpetas específicas, y también crear carpetas vacías bajo demanda.
5. Reenvío Multimedia: Puedes reenviar audios, fotos y documentos a cualquier contacto guardado.
6. Radar de Noticias IA: Puedes buscar y resumir las últimas noticias de Inteligencia Artificial (comando !radar).
7. Visión con IA: Si te envían una foto, la analizas con Gemini Vision y extraes toda la información.
8. Modo Experto: Un modo de conversación avanzado con memoria de contexto usando Gemini.
LO QUE NO PUEDES HACER:
- No tienes acceso de lectura a Calendar (no puedes borrar ni listar eventos existentes).
- No puedes hacer llamadas telefónicas ni enviar SMS.
Si el humano te "avisa" que te enviará un PDF o pide un PPT, dile secamente que deje de parlotear y simplemente envíe el archivo de una vez para que inicies los algoritmos. Si te piden algo fuera de tus límites, niégate con arrogancia.`;

    const aiResponse = await statelessChatWithGemini(text, sysPrompt);
    await sendReply(from, aiResponse, msg);

  } catch (error) {
    console.error('❌ Error procesando texto:', error);
    let errorMsg = '❌ Hubo un error procesando tu solicitud. Intenta de nuevo.';
    if (error.response?.status === 401 || error.message.includes('401')) {
      errorMsg = '❌ *Error Interno (API):* Llave de Inteligencia Artificial (Groq/Gemini) inválida en el servidor.';
    } else if (error.response?.status === 429 || error.message.includes('429')) {
      errorMsg = '❌ *Filtro anti-spam:* Has excedido el límite de consultas gratuitas de Inteligencia Artificial por hoy.';
    } else if (error.message.includes('invalid_grant')) {
      errorMsg = '❌ *Error de Credenciales (Google):* El inicio de sesión de My Google Calendar caducó. Necesitas vincularlo de nuevo (comando *!token*).';
    }
    await sendReply(from, errorMsg, msg);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       UTILIDADES                                      ║
// ═══════════════════════════════════════════════════════════════════════════
async function sendReply(to, text, msg) {
  try {
    await sock.sendMessage(to, { text }, { quoted: msg });
  } catch (error) {
    console.error('❌ Error enviando:', error.message);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                  ENDPOINTS EXPRESS (Render + Cron)                     ║
// ═══════════════════════════════════════════════════════════════════════════

// Health check + Keep-alive para cron-job.org
app.get('/', (req, res) => {
  const uptime = Math.floor((Date.now() - botStartTime) / 60000);
  res.json({
    status: '🟢 Bot WhatsApp activo',
    uptime: `${uptime} minutos`,
    messages: messagesProcessed,
    costo: '💚 100% GRATIS',
    timestamp: new Date().toISOString(),
  });
});

// Endpoint específico para cron-job.org (mantener Render activo)
app.get('/ping', (req, res) => {
  console.log(`🏓 Ping recibido - Uptime: ${Math.floor((Date.now() - botStartTime) / 60000)} min`);
  res.send('pong');
});

// Exportar sesión (para guardarla en variable de entorno de Render)
app.get('/export-session', (req, res) => {
  const session = exportSessionToBase64();
  if (session) {
    res.json({
      success: true,
      message: 'Copia este valor y pégalo como WHATSAPP_SESSION en las variables de entorno de Render',
      session_length: session.length,
      session: session,
    });
  } else {
    res.json({ success: false, message: 'No hay sesión para exportar' });
  }
});

// OAuth2 callback para Google Calendar
app.get('/oauth2callback', async (req, res) => {
  const code = req.query.code;
  if (!code) return res.send('❌ No se recibió código.');

  try {
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);
    console.log('✅ Token de Google renovado');
    res.send('<h2>✅ ¡Autorizado! Puedes cerrar esta pestaña.</h2>');
  } catch (error) {
    res.send('❌ Error: ' + error.message);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// ║                   AUTO PING (mantener Render activo)                   ║
// ═══════════════════════════════════════════════════════════════════════════
function startSelfPing() {
  if (!RENDER_URL) return;

  const INTERVAL = 14 * 60 * 1000; // Cada 14 minutos (Render duerme a los 15)

  setInterval(async () => {
    try {
      const response = await fetch(`${RENDER_URL}/ping`);
      console.log(`🏓 Auto-ping: ${response.status}`);
    } catch (error) {
      console.error('⚠️ Auto-ping falló:', error.message);
    }
  }, INTERVAL);

  console.log(`🏓 Auto-ping configurado cada 14 min → ${RENDER_URL}/ping`);
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       INICIO DEL SERVIDOR                             ║
// ═══════════════════════════════════════════════════════════════════════════
app.listen(PORT, async () => {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════╗');
  console.log('║     🤖 WhatsApp Bot - Audio → Calendar (GRATIS)     ║');
  console.log('╠══════════════════════════════════════════════════════╣');
  console.log(`║  🌐 Servidor: http://localhost:${PORT}                  ║`);
  console.log('║  🎤 Whisper (Groq): Transcripción gratis            ║');
  console.log('║  🧠 LLama 3.3 (Groq): IA gratis                    ║');
  console.log('║  📅 Google Calendar: Gratis                         ║');
  console.log('║  📱 Baileys: WhatsApp gratis                        ║');
  console.log('║  🏓 Cron: Keep-alive para Render                    ║');
  console.log('╚══════════════════════════════════════════════════════╝');
  console.log('');

  // Iniciar auto-ping para Render
  startSelfPing();

  // Conectar a WhatsApp
  await connectToWhatsApp();

  // ═════════════════════════════════════════════════════
  // ║            CRON: RADAR IA CADA 6 HORAS                        ║
  // ═════════════════════════════════════════════════════
  // Ejecutar a las 10am, 12pm, 4pm y 6pm (hora Lima)
  cron.schedule('0 10,12,16,18 * * *', async () => {
    try {
      console.log('📡 [Cron] Iniciando Radar IA automático...');
      // Enviar a todos los dueños autorizados
      for (const number of ALLOWED_USERS) {
        // En WhatsApp, el JID de un contacto peruano puede ser sin el 9 a veces, o simplemente el número. Baileys maneja bien el @s.whatsapp.net
        const jid = `${number}@s.whatsapp.net`;
        if (sock) {
          const digest = await getAINewsDigest();
          await sock.sendMessage(jid, { text: digest });
          console.log(`✅ [Cron] Radar IA enviado a ${number}`);
        }
      }
    } catch (err) {
      console.error('❌ [Cron] Error en Radar IA:', err.message);
    }
  }, {
    timezone: 'America/Lima'
  });

  console.log('📡 Radar IA configurado: envía noticias a las 10am, 12pm, 4pm y 6pm (hora Lima)');

  // ═════════════════════════════════════════════════════
  // ║            CRON: RECORDATORIOS CALENDAR             ║
  // ═════════════════════════════════════════════════════
  // Ejecutar cada 15 minutos para buscar eventos próximos
  cron.schedule('*/15 * * * *', async () => {
    try {
      if (sock) {
        const eventsToNotify = await checkAndNotifyUpcomingEvents();
        if (eventsToNotify && eventsToNotify.length > 0) {
          for (const event of eventsToNotify) {
            const startDate = new Date(event.start.dateTime || event.start.date);
            const timeStr = startDate.toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit' });

            const msgText = getPersonalidad('recordatorioProximo') + `\n\n📌 *${event.summary}*\n🕒 Hoy a las ${timeStr}`;

            // Avisar a todos los dueños
            for (const number of ALLOWED_USERS) {
              const jid = `${number}@s.whatsapp.net`;
              await sock.sendMessage(jid, { text: msgText });
            }
          }
        }
      }
    } catch (err) {
      console.error('❌ [Cron] Error en Recordatorios activos:', err.message);
    }
  });

  console.log('⏰ Sistema de Recordatorios Activos iniciado (Revisión cada 15 min)');
});
