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
import { transcribeAudio, analyzeText, chatWithAI } from './services/groq.js';
import { createEvent, oauth2Client } from './services/calendar.js';
import { analyzeImageWithGemini, chatWithGemini } from './services/gemini.js';
import { createNotebook, addSourceFile, generateStudioArtifact, downloadArtifact } from './services/notebooklm.js';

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
const STATE_NOTEBOOKLM = 'NOTEBOOKLM';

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

function setUserNotebookId(from, id) {
  if (!userSessions[from]) {
    userSessions[from] = {};
  }
  userSessions[from].notebookId = id;
}

function getUserNotebookId(from) {
  return userSessions[from]?.notebookId || null;
}

let sock = null;
let myJid = null; // Tu propio JID (número) - el bot SOLO responde en tu chat personal
let botStartTime = Date.now();
let messagesProcessed = 0;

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

  // ─── DOCUMENTOS (NOTEBOOKLM) ────────────────────────────────────────
  if (messageContent.documentMessage) {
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
  await sendReply(from,
    '🎤 Envíame un *audio* para agendar\n💬 O escribe un *texto* para chatear con IA',
    msg
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR AUDIO                                  ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleAudio(msg, from) {
  try {
    console.log('🎤 Procesando audio...');
    await sendReply(from, '🎧 *Procesando tu audio...* Dame un momento.', msg);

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
    const tmpPath = path.join(tmpDir, `audio_${Date.now()}.ogg`);
    fs.writeFileSync(tmpPath, buffer);

    // 3. Transcribir con Whisper
    const transcription = await transcribeAudio(tmpPath);

    // Limpiar temporal
    try { fs.unlinkSync(tmpPath); } catch (e) { /* ignore */ }

    if (!transcription || transcription.trim().length === 0) {
      await sendReply(from, '❌ No entendí el audio. Intenta hablar más claro.', msg);
      return;
    }

    const lowerTrans = transcription.toLowerCase();
    const currentState = getUserState(from);

    // ─── Orquestador: Interceptor de Comandos por Voz ─────────────
    if (lowerTrans.includes('activa el modo súper') || lowerTrans.includes('modo súper inteligente')) {
      setUserState(from, STATE_GEMINI);
      userSessions[from].geminiHistory = [];
      await sendReply(from, `📝 *Escuché:* "${transcription}"\n\n🧠 *Modo Súper Inteligente ACTIVADO (por voz)*\nGemini te asiste desde ahora sin tocar el Calendario.\nDi o escribe "Salir de este modo" para regresar.`, msg);
      return;
    }

    if (lowerTrans.includes('salir del modo') || lowerTrans.includes('salir de este modo') || lowerTrans.includes('volver al modo normal')) {
      setUserState(from, STATE_NORMAL);
      userSessions[from].geminiHistory = [];
      await sendReply(from, `📝 *Escuché:* "${transcription}"\n\n✅ *Modo Súper Inteligente DESACTIVADO*\nDe vuelta al Agendador de Google Calendar.`, msg);
      return;
    }

    // ─── Ruteo según el Estado Actual ─────────────────────────────
    if (currentState === STATE_GEMINI) {
      await sendReply(from, `📝 *Escuché:* "${transcription}"\n\n🧠 _[Zafiro Experta]_ Pensando...`, msg);
      if (!userSessions[from].geminiHistory) userSessions[from].geminiHistory = [];
      const aiResponse = await chatWithGemini(transcription, userSessions[from].geminiHistory);
      userSessions[from].geminiHistory.push({ role: "user", parts: [{ text: transcription }] });
      userSessions[from].geminiHistory.push({ role: "model", parts: [{ text: aiResponse }] });
      await sendReply(from, aiResponse, msg);
      return;
    }

    if (currentState === STATE_NOTEBOOKLM) {
      await sendReply(from, `📝 *Escuché un audio en modo NLM...*\n_(Usa los números 1, 2 o 3 en texto para generar artefactos, o di "salir del modo")_`, msg);
      return;
    }

    // ─── Flujo STATE_NORMAL (Audio a Calendario/Chat) ─────────────
    await sendReply(from,
      `📝 *Escuché:*\n"${transcription}"\n\n🧠 _Analizando intención..._`,
      msg
    );

    // 4. Analizar con IA
    const eventDetails = await analyzeText(transcription);

    // Si la IA detecta que no es un evento, respondemos como chat
    if (eventDetails.is_event === false) {
      const aiResponse = await chatWithAI(transcription);
      await sendReply(from, aiResponse, msg);
      return;
    }

    if (eventDetails.error) {
      await sendReply(from, '⚠️ La IA tuvo dificultades, pero intentaré agendar.', msg);
    }

    // 5. Crear evento en Calendar
    try {
      const eventLink = await createEvent(eventDetails);
      const dateStr = new Date(eventDetails.start).toLocaleString('es-ES', {
        timeZone: 'America/Lima',
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });

      await sendReply(from,
        `✅ *¡Evento agendado!*\n\n` +
        `📌 *${eventDetails.summary}*\n` +
        `📅 ${dateStr}\n` +
        `📝 ${eventDetails.description || ''}\n\n` +
        `🔗 ${eventLink}`,
        msg
      );
    } catch (calendarError) {
      const errMsg = calendarError.response?.data?.error?.message
        || calendarError.message || 'Error desconocido';

      if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token')) {
        await sendReply(from,
          '⚠️ El acceso a Google Calendar expiró.\nEl admin debe ejecutar: *npm run token*',
          msg
        );
      } else {
        await sendReply(from, `❌ Error al agendar: ${errMsg}`, msg);
      }
    }

  } catch (error) {
    console.error('❌ Error procesando audio:', error);
    await sendReply(from, '❌ Error procesando tu audio. Intenta de nuevo.', msg);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR IMAGEN (GEMINI)                        ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleImage(msg, from) {
  try {
    const currentState = getUserState(from);
    console.log('🖼️ Procesando imagen con Gemini...');
    await sendReply(from, '👁️ *Leyendo tu imagen...* Dame un momento.', msg);

    // 1. Descargar imagen
    const buffer = await downloadMediaMessage(msg, 'buffer', {});
    if (!buffer || buffer.length === 0) {
      await sendReply(from, '❌ No pude descargar la imagen.', msg);
      return;
    }

    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    const mime = msg.message.imageMessage.mimetype || 'image/jpeg';
    const ext = mime.split('/')[1] || 'jpg';
    const tmpPath = path.join(tmpDir, `img_${Date.now()}.${ext}`);
    fs.writeFileSync(tmpPath, buffer);

    // 2. Extraer Texto con Gemini Vision
    const extractedText = await analyzeImageWithGemini(tmpPath, mime);

    // Limpiar tmp
    try { fs.unlinkSync(tmpPath); } catch (e) { }

    if (!extractedText) {
      await sendReply(from, '❌ No logré extraer texto útil o entender esa imagen.', msg);
      return;
    }

    // ─── Ruteo según el Estado Actual ─────────────────────────────
    if (currentState === STATE_GEMINI) {
      await sendReply(from, `📸 *Observé en la imagen:*\n"${extractedText}"\n\n🧠 _[Zafiro Experta]_ Pensando en base a la foto...`, msg);

      const promptToGemini = `[El usuario acaba de enviar una imagen y el sistema de visión de Gemini extrajo esto: "${extractedText}"]. Responde a la imagen o comenta sobre ella.`;

      if (!userSessions[from].geminiHistory) userSessions[from].geminiHistory = [];
      const aiResponse = await chatWithGemini(promptToGemini, userSessions[from].geminiHistory);

      userSessions[from].geminiHistory.push({ role: "user", parts: [{ text: `Envié esta imagen. Tu visión dijo: ${extractedText}` }] });
      userSessions[from].geminiHistory.push({ role: "model", parts: [{ text: aiResponse }] });

      await sendReply(from, aiResponse, msg);
      return;
    }

    // ─── Flujo Normal: Intentar crear evento ────────────────────────
    await sendReply(from,
      `📸 *Gemini detectó:*\n"${extractedText}"\n\n🧠 _Verificando si hay algún evento para agendar..._`,
      msg
    );

    // 3. Pasar contexto al analizador de Groq/Calendar
    const eventDetails = await analyzeText(extractedText);

    if (eventDetails.error) {
      await sendReply(from, '⚠️ No se encontró un evento claro, pero aquí tienes la lectura de la imagen.', msg);
      return;
    }

    // 4. Crear el evento
    try {
      const eventLink = await createEvent(eventDetails);
      const dateStr = new Date(eventDetails.start).toLocaleString('es-ES', {
        timeZone: 'America/Lima',
        weekday: 'long', year: 'numeric', month: 'long',
        day: 'numeric', hour: '2-digit', minute: '2-digit',
      });

      await sendReply(from,
        `✅ *¡Gran Evento Agendado desde la Imagen!*\n\n` +
        `📌 *${eventDetails.summary}*\n` +
        `📅 ${dateStr}\n` +
        `📝 ${eventDetails.description || ''}\n\n` +
        `🔗 ${eventLink}`,
        msg
      );
    } catch (e) {
      await sendReply(from, `❌ Error al agendar: ${e.message}`, msg);
    }

  } catch (error) {
    console.error('❌ Error procesando imagen:', error);
    await sendReply(from, '❌ Error al procesar tu imagen.', msg);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR DOCUMENTO                              ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleDocument(msg, from) {
  try {
    const docMsg = msg.message.documentMessage;
    const fileName = docMsg.fileName || `documento_${Date.now()}.pdf`;

    console.log(`📄 Procesando documento: ${fileName}`);
    await sendReply(from, `📥 *Descargando documento:* ${fileName}...\nDame un momento.`, msg);

    // 1. Descargar el documento
    const buffer = await downloadMediaMessage(msg, 'buffer', {});

    if (!buffer || buffer.length === 0) {
      await sendReply(from, '❌ No pude descargar el documento. Intenta de nuevo.', msg);
      return;
    }

    // 2. Guardar archivo
    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    const tmpPath = path.join(tmpDir, fileName);
    fs.writeFileSync(tmpPath, buffer);

    // 3. Pasar al Estado NOTEBOOKLM
    setUserState(from, STATE_NOTEBOOKLM);

    // 4. Intentar subirlo a NotebookLM
    await sendReply(from, `✅ Guardado.\n\n📚 *Conectando a tu IA de NotebookLM...* 🔌`, msg);

    // 4.1. Crear Cuaderno
    const nbName = `Doc_${Date.now()}`;
    const createRes = await createNotebook(nbName);
    if (!createRes.success) {
      await sendReply(from, `❌ Falló la conexión local con NotebookLM:\n${createRes.error}`, msg);
      return;
    }
    const nbId = createRes.notebook_id;

    // 4.2. Subir PDF al Cuaderno
    const nlmRes = await addSourceFile(nbId, tmpPath, fileName);

    // Limpiar Temp
    try { fs.unlinkSync(tmpPath); } catch (e) { }

    if (!nlmRes.success) {
      await sendReply(from, `⚠️ Error inyectando el PDF en NotebookLM:\n${nlmRes.error}`, msg);
      setUserState(from, STATE_NORMAL);
    } else {
      setUserNotebookId(from, nbId);
      await sendReply(from,
        `✅ ¡*${fileName}* inyectado en NotebookLM!\n\n` +
        `¿Qué deseas que genere con este documento?\n` +
        `Escribe el *NÚMERO*:\n\n` +
        `*1.* 📈 Infografía Visual\n` +
        `*2.* 📊 Reporte PDF\n` +
        `*3.* 🎙️ Podcast (Audio MP3)\n\n` +
        `_(O escribe "Salir" para terminar)_`,
        msg
      );
    }

  } catch (error) {
    console.error('❌ Error procesando documento:', error);
    await sendReply(from, '❌ Error al leer o descargar el documento.', msg);
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                       PROCESAR TEXTO                                  ║
// ═══════════════════════════════════════════════════════════════════════════
async function handleText(text, from, msg) {
  try {
    const lower = text.toLowerCase().trim();
    console.log(`💬 Texto: "${text}"`);

    const currentState = getUserState(from);

    // ─── Orquestador: Interceptor de Comandos de Estado ─────────────
    if (lower.includes('activa el modo súper inteligente') ||
      lower.includes('modo experto') ||
      lower.includes('modo súper')) {
      setUserState(from, STATE_GEMINI);
      userSessions[from].geminiHistory = [];
      await sendReply(from, '🧠 *Modo Súper Inteligente ACTIVADO*\n\nGemini procesará todas tus peticiones a partir de ahora, sin interactuar con tu Calendario.\nPara volver, escribe: *"Salir de este modo"* o *"Volver al modo normal"*.', msg);
      return;
    }

    if (lower.includes('salir del modo') ||
      lower.includes('salir de este modo') ||
      lower.includes('volver al modo normal') ||
      lower.includes('terminar modo')) {
      if (currentState !== STATE_NORMAL) {
        setUserState(from, STATE_NORMAL);
        userSessions[from].geminiHistory = [];
        await sendReply(from, '✅ *Modo Súper Inteligente DESACTIVADO*\n\nDe vuelta al modo normal del Agendador de Google Calendar.', msg);
      } else {
        await sendReply(from, 'Ya te encuentras en el modo normal.', msg);
      }
      return;
    }

    // ─── Ruteo según el Estado Actual ─────────────────────────────
    if (currentState === STATE_GEMINI) {
      await sendReply(from, '🧠 _[Zafiro Experta]_ Procesando...', msg);
      if (!userSessions[from].geminiHistory) userSessions[from].geminiHistory = [];
      const aiResponse = await chatWithGemini(text, userSessions[from].geminiHistory);
      userSessions[from].geminiHistory.push({ role: "user", parts: [{ text: text }] });
      userSessions[from].geminiHistory.push({ role: "model", parts: [{ text: aiResponse }] });
      await sendReply(from, aiResponse + '\n\n_(Recuerda decir "Salir del modo" cuando termines)_', msg);
      return;
    }

    if (currentState === STATE_NOTEBOOKLM) {
      if (['salir', 'salir del modo', 'volver', 'cancelar'].includes(lower)) {
        setUserState(from, STATE_NORMAL);
        setUserNotebookId(from, null);
        await sendReply(from, '✅ Cerré tu carpeta en NotebookLM. ¿En qué más te ayudo?', msg);
        return;
      }

      const nbId = getUserNotebookId(from);
      if (!nbId) {
        await sendReply(from, '⚠️ No tienes un cuaderno activo. Sube un documento primero.', msg);
        setUserState(from, STATE_NORMAL);
        return;
      }

      // ── Mapeo de Selección ──
      const optionMap = {
        '1': { type: 'infographic', name: 'Infografía Visual' },
        '2': { type: 'report', name: 'Reporte' },
        '3': { type: 'audio', name: 'Podcast / Audio' }
      };

      const selected = optionMap[text.trim()];

      if (!selected) {
        await sendReply(from, '❓ Ingresa solo un número (1, 2 o 3) o escribe "Salir".', msg);
        return;
      }

      try {
        await sendReply(from, `⏳ Generando tu *${selected.name}* en NotebookLM...\nEsto puede tomar un par de minutos, Zafiro te asiste y te notificará cuando acabe. ¡No te vayas!`, msg);

        // 1. Mandar a Generar
        const genRes = await generateStudioArtifact(nbId, selected.type);
        if (!genRes.success) throw new Error(genRes.error || "Falla al ordenar la creación en NLM");

        // 2. Descargar el Render Final (Espera larga)
        await sendReply(from, `📥 Render de NotebookLM completado. Ahora lo estoy descargando a tu WhatsApp...`, msg);
        const dlRes = await downloadArtifact(nbId, selected.type);

        if (!dlRes.success) throw new Error(dlRes.error || "Falla al descargar el archivo");

        const ext = selected.type === 'audio' ? 'm4a' : selected.type === 'infographic' ? 'png' : 'md';
        const docName = dlRes.filename || `NotebookLM_Zafiro.${ext}`;

        // 3. Escribir temporal y Enviar
        const tmpPath = path.join('./tmp', docName);
        fs.writeFileSync(tmpPath, dlRes.buffer);

        if (selected.type === 'audio') {
          await sock.sendMessage(from, {
            audio: { url: tmpPath },
            mimetype: 'audio/mp4',
            ptt: false
          }, { quoted: msg });
        } else if (selected.type === 'infographic') {
          await sock.sendMessage(from, {
            image: { url: tmpPath },
            caption: '📈 Infografía de tu documento por NotebookLM.'
          }, { quoted: msg });
        } else {
          await sock.sendMessage(from, {
            document: { url: tmpPath },
            mimetype: dlRes.contentType || 'application/pdf',
            fileName: docName
          }, { quoted: msg });
        }

        // Limpieza final
        try { fs.unlinkSync(tmpPath); } catch (e) { }
        await sendReply(from, '🎉 ¡Aquí tienes el resultado! Puedes pedir otro número o escribir "Salir".', msg);

      } catch (err) {
        await sendReply(from, '❌ NotebookLM rebotó en error: ' + err.message, msg);
      }
      return;
    }

    // ─── Flujo STATE_NORMAL (Comandos Básicos) ────────────────────
    if (['hola', 'hi', 'hello', 'hey', 'inicio'].includes(lower)) {
      await sendReply(from, '👋 *Hola, soy Zafiro 💎. ¿Qué quieres que agende o anote por ti?*', msg);
      return;
    }

    if (['menu', 'menú'].includes(lower)) {
      await sendReply(from,
        '📋 *MENÚ ZAFIRO* 💎\n\n' +
        '🎤 *Enviar audio* → Agendar evento\n' +
        '💬 *Escribir texto* → Chat con IA\n' +
        '📅 *"agendar [detalle]"* → Agendar por texto\n\n' +
        '📌 *Comandos:* menu | estado | ayuda',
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
        `🧠 IA: Groq (gratis)\n` +
        `📅 Calendar: Configurado\n` +
        `⏰ ${hora}`,
        msg
      );
      return;
    }

    if (['ayuda', 'help'].includes(lower)) {
      await sendReply(from,
        '❓ *CÓMO USAR EL BOT*\n\n' +
        '1️⃣ *Agendar por voz:*\n' +
        '   🎤 Envía un audio con los detalles\n' +
        '   _"Reunión con Juan mañana a las 3pm"_\n\n' +
        '2️⃣ *Chatear con IA:*\n' +
        '   💬 Escribe cualquier pregunta\n\n' +
        '3️⃣ *Agendar por texto:*\n' +
        '   📝 *agendar* Reunión mañana 3pm',
        msg
      );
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

    // ─── Agendar por texto ──────────────────────────────────────────
    if (lower.startsWith('agendar ') || lower.startsWith('agenda ')) {
      const eventText = text.replace(/^(agendar|agenda)\s+/i, '');
      await sendReply(from, '🧠 _Analizando tu evento..._', msg);

      const eventDetails = await analyzeText(eventText);

      try {
        const eventLink = await createEvent(eventDetails);
        const dateStr = new Date(eventDetails.start).toLocaleString('es-ES', {
          timeZone: 'America/Lima',
          weekday: 'long', year: 'numeric', month: 'long',
          day: 'numeric', hour: '2-digit', minute: '2-digit',
        });

        await sendReply(from,
          `✅ *¡Evento agendado!*\n\n` +
          `📌 *${eventDetails.summary}*\n` +
          `📅 ${dateStr}\n` +
          `🔗 ${eventLink}`,
          msg
        );
      } catch (err) {
        await sendReply(from, `❌ Error al agendar: ${err.message}`, msg);
      }
      return;
    }

    // ─── Chat con IA ────────────────────────────────────────────────
    const aiResponse = await chatWithAI(text);
    await sendReply(from, aiResponse, msg);

  } catch (error) {
    console.error('❌ Error procesando texto:', error);
    await sendReply(from, '❌ Error. Intenta de nuevo.', msg);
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
});
