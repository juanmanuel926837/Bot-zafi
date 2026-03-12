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
import { createEvent, oauth2Client, checkAndNotifyUpcomingEvents } from './services/calendar.js';
import { analyzeImageWithGemini, chatWithGemini, analyzePDFWithGemini, generateAdvancedHTMLWithGemini } from './services/gemini.js';
import { generatePPT, generatePDFReport, generateProfessionalPDFReport } from './services/docgen.js';
import { getPersonalidad } from './personalidad.js';
import cron from 'node-cron';
import { getAINewsDigest } from './services/newsRadar.js';
import { uploadFileToDrive } from './services/drive.js';

dotenv.config();

const app = express();
app.use(express.json({ limit: '50mb' }));

const PORT = process.env.PORT || 3000;
const RENDER_URL = process.env.RENDER_URL || '';
const ALLOWED_USERS = ['51901655069', '267567956517117'];

// ÔöÇÔöÇÔöÇ GESTOR DE SESIONES DE USUARIO (M├üQUINA DE ESTADOS) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
const userSessions = {};
const STATE_NORMAL = 'NORMAL';
const STATE_GEMINI = 'GEMINI';
const STATE_DOCUMENT = 'DOCUMENT';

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
let myJid = null; // Tu propio JID (n├║mero) - el bot SOLO responde en tu chat personal
let botStartTime = Date.now();
let messagesProcessed = 0;

// ÔöÇÔöÇÔöÇ TEMPORIZADOR DE PURGA (DEAD MAN'S SWITCH) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
function startAutoClearTimer(from, msg) {
  if (userSessions[from]?.clearTimer) clearTimeout(userSessions[from].clearTimer);
  if (!userSessions[from]) userSessions[from] = {};
  
  userSessions[from].clearTimer = setTimeout(async () => {
    const currentState = getUserState(from);
    if (currentState === STATE_NORMAL) return; 
    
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

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                SESI├ôN PERSISTENTE (para Render)                        Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ

// En Render, el filesystem se borra en cada redeploy.
// Guardamos la sesi├│n como variable de entorno codificada en base64.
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
      console.log('Ô£à Sesi├│n de WhatsApp restaurada desde variable de entorno');
      return true;
    } catch (error) {
      console.error('ÔÜá´©Å Error restaurando sesi├│n:', error.message);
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
    console.error('ÔÜá´©Å Error exportando sesi├│n:', error.message);
    return null;
  }
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                    CONEXI├ôN A WHATSAPP (BAILEYS)                      Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
async function connectToWhatsApp() {
  // Intentar restaurar sesi├│n de env (para Render)
  restoreSessionFromEnv();

  const { state, saveCreds } = await useMultiFileAuthState('./auth_session');

  // Obtener la ├║ltima versi├│n de WhatsApp Web (evita error 405)
  let version;
  try {
    const versionInfo = await fetchLatestWaWebVersion({});
    version = versionInfo.version;
    console.log(`­ƒô▒ WhatsApp Web versi├│n: ${version}`);
  } catch (e) {
    version = [2, 3000, 1015901307];
    console.log('ÔÜá´©Å Usando versi├│n por defecto:', version);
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

  // ÔöÇÔöÇÔöÇ Evento: Actualizaci├│n de conexi├│n ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('');
      console.log('ÔòöÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòù');
      console.log('Ôòæ   ­ƒô▒ ESCANEA EL C├ôDIGO QR CON WHATSAPP              Ôòæ');
      console.log('Ôòæ   WhatsApp ÔåÆ Ôï« ÔåÆ Dispositivos vinculados ÔåÆ +        Ôòæ');
      console.log('ÔòÜÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòØ');
      console.log('');
      qrcode.generate(qr, { small: true });
      console.log('');
    }

    if (connection === 'close') {
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

      console.log(`ÔÜá´©Å Conexi├│n cerrada. C├│digo: ${statusCode}`);

      if (shouldReconnect) {
        console.log('­ƒöä Reconectando en 5 segundos...');
        setTimeout(connectToWhatsApp, 5000);
      } else {
        console.log('­ƒÜ¬ Sesi├│n cerrada. Elimina auth_session/ y vuelve a escanear el QR.');
      }
    }

    if (connection === 'open') {
      // Guardar nuestro propio JID
      myJid = sock.user?.id;
      console.log('');
      console.log('ÔòöÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòù');
      console.log('Ôòæ   Ô£à ┬íWHATSAPP CONECTADO EXITOSAMENTE!              Ôòæ');
      console.log('Ôòæ   ­ƒñû Bot activo para TODOS los chats de texto/audio Ôòæ');
      console.log(`Ôòæ   ­ƒô▒ Tu JID: ${myJid}`);
      console.log('Ôòæ   ­ƒöô Respondiendo a m├║ltiples contactos             Ôòæ');
      console.log('ÔòÜÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòØ');
      console.log('');
    }
  });

  // ÔöÇÔöÇÔöÇ Guardar credenciales ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  sock.ev.on('creds.update', saveCreds);

  // ÔöÇÔöÇÔöÇ Evento: Mensajes recibidos ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        await handleMessage(msg);
      } catch (error) {
        console.error('ÔØî Error procesando mensaje:', error.message);
      }
    }
  });
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                    MANEJO DE MENSAJES                                 Ôòæ
// Ôòæ    ­ƒöô Procesa mensajes de cualquier contacto                          Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ

async function handleMessage(msg) {
  if (msg.key.remoteJid === 'status@broadcast') return;
  const messageContent = msg.message;
  if (!messageContent) return;

  // ­ƒöÆ FILTRO 1: Ignorar los mensajes enviados por el propio bot (para evitar bucles)
  if (msg.key.fromMe) return;

  // ­ƒöÆ FILTRO 2: Ignorar CUALQUIER mensaje que NO sea del DUE├æO (51901655069)
  const from = msg.key.remoteJid || '';
  let senderNumber = from.split('@')[0]; // Ej: 51901655069 o 51901655069:1
  if (senderNumber.includes(':')) {
    senderNumber = senderNumber.split(':')[0];
  }

  console.log(`[DEBUG] Recibido mensaje de: ${senderNumber} | Esperando a los DUE├æOS: ${ALLOWED_USERS.join(', ')}`);

  if (!ALLOWED_USERS.includes(senderNumber)) {
    // Es un mensaje de alguien m├ís, ignorar silenciosamente
    console.log(`[DEBUG] Ignorado: El remitente ${senderNumber} no es due├▒o.`);
    return;
  }

  messagesProcessed++;
  console.log(`\n­ƒô¿ [#${messagesProcessed}] Mensaje recibido de DUE├æO: ${senderNumber}`);

  // ÔöÇÔöÇÔöÇ AUDIO / NOTA DE VOZ ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  if (messageContent.audioMessage) {
    await handleAudio(msg, from);
    return;
  }

  // ÔöÇÔöÇÔöÇ IMAGENES (GEMINI VISION) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  if (messageContent.imageMessage) {
    await handleImage(msg, from);
    return;
  }

  // ÔöÇÔöÇÔöÇ DOCUMENTOS (Generador PPT/PDF con Gemini) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  if (messageContent.documentMessage) {
    await handleDocument(msg, from);
    return;
  }

  // ÔöÇÔöÇÔöÇ TEXTO ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  const text = messageContent.conversation
    || messageContent.extendedTextMessage?.text
    || '';

  if (text) {
    await handleText(text, from, msg);
    return;
  }

  // ÔöÇÔöÇÔöÇ OTRO TIPO ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
  // Ignorar silenciosamente otros tipos de mensajes (stickers, reacciones, etc)
  console.log(`[DEBUG] Ignorando mensaje de tipo no soportado: ${Object.keys(messageContent).join(', ')}`);
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                       PROCESAR AUDIO                                  Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
async function handleAudio(msg, from) {
  let tmpPath = null;
  try {
    console.log('­ƒÄñ Procesando audio...');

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
      await sendReply(from, 'ÔØî No pude descargar el audio. Intenta de nuevo.', msg);
      return;
    }

    console.log(`­ƒôª Audio: ${(buffer.length / 1024).toFixed(1)} KB`);

    // 2. Guardar temporalmente
    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    tmpPath = path.join(tmpDir, `audio_${Date.now()}.ogg`);
    fs.writeFileSync(tmpPath, buffer);

    // Mover asignaci├│n de lastMedia AQU├ì para garantizar seguimiento incluso si la API falla
    if (!userSessions[from]) userSessions[from] = {};
    userSessions[from].lastMedia = {
        type: 'audio',
        path: tmpPath,
        mime: 'audio/ogg'
    };

    // 3. Transcribir con Whisper
    const transcription = await transcribeAudio(tmpPath);

    if (!transcription || transcription.trim().length === 0) {
      await sendReply(from, 'ÔØî No entend├¡ el audio. Intenta hablar m├ís claro.', msg);
      return;
    }

    // Responder solo con la confirmaci├│n de lo que se escuch├│
    await sendReply(from, `­ƒôØ *Escuch├®:* "${transcription}"`, msg);

    // 4. Pasar a procesamiento de texto normal
    await handleText(transcription, from, msg, true);

  } catch (error) {
    console.error('ÔØî Error procesando audio:', error);
    let errorMsg = 'ÔØî Ocurri├│ un error leyendo tu audio. Intenta de nuevo.';
    if (error.response?.status === 401 || error.message.includes('401')) {
      errorMsg = 'ÔØî *Error Interno (API):* Llave de transcripci├│n inv├ílida o expirada.';
    } else if (error.response?.status === 429 || error.message.includes('429')) {
      errorMsg = 'ÔØî *Error de Cuota:* Has alcanzado el l├¡mite gratuito de transcripci├│n de audios.';
    }
    await sendReply(from, errorMsg, msg);
  } finally {
    // Ya no borramos el tmpPath aqu├¡, se borra cuando llegue el siguiente media
    // o al ejecutar ciertas acciones terminales.
  }
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                       PROCESAR IMAGEN (GEMINI)                        Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
async function handleImage(msg, from) {
  let tmpPath = null;
  try {
    const currentState = getUserState(from);
    console.log('­ƒû╝´©Å Procesando imagen con Gemini...');
    await sendReply(from, getPersonalidad('recibeFoto'), msg);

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
      await sendReply(from, getPersonalidad('errorFoto'), msg);
      return;
    }

    // 3. Activar modo experto y preguntar qu├® hacer
    setUserState(from, STATE_GEMINI);
    if (!userSessions[from].geminiHistory) userSessions[from].geminiHistory = [];

    // Guardar contexto para Drive y Reenv├¡o
    userSessions[from].imagePath = tmpPath;
    userSessions[from].imageMime = mime;

    await sendReply(from,
      `­ƒô© *Mi escaneo revela lo siguiente:*\n\n"${extractedText}"\n\n` +
      `­ƒºá *[Modo de Superioridad Activado]*\n` +
      `┬┐Qu├® orden pretendes darme respecto a estos p├¡xeles y texto? ┬┐Traducir, deducir, resumir o crear un evento?\n` +
      `*(O envia "Guardar en Drive" para respaldarlo en tu nube)*\n` +
      `(Escribe *"Salir"* si tu limitada atenci├│n ya se agot├│)`,
      msg
    );
    
    // Iniciar el temporizador de inactividad
    startAutoClearTimer(from, msg);
    return;

  } catch (error) {
    console.error('ÔØî Error procesando imagen:', error);
    await sendReply(from, 'ÔØî Error al procesar tu imagen.', msg);
    // Ya no limpiamos tmpPath en el catch para no crear inconsistencias en lastMedia
  } finally {
    // Ya no limpiamos tmp aqu├¡ porque podr├¡amos necesitarlo para Drive. Lo limpiaremos al salir del estado.
  }
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                       PROCESAR DOCUMENTO (PPT / PDF)                  Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
async function handleDocument(msg, from) {
  let tmpPath = null;
  try {
    const docMsg = msg.message.documentMessage;
    // A├▒adir timestamp al nombre para evitar colisiones
    const rawName = docMsg.fileName || 'documento.pdf';
    const fileName = `${Date.now()}_${rawName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

    console.log(`­ƒôä Procesando documento: ${rawName}`);
    await sendReply(from, `­ƒôÑ *${rawName}*\n` + getPersonalidad('recibeDocumento'), msg);

    // 1. Descargar el documento
    // Limpiar media anterior para no saturar disco local
    if (userSessions[from] && userSessions[from].lastMedia && userSessions[from].lastMedia.path) {
      const oldPath = userSessions[from].lastMedia.path;
      if (oldPath !== userSessions[from].imagePath && oldPath !== userSessions[from].docPath) {
        try { fs.unlinkSync(oldPath); } catch (e) {}
      }
    }

    const buffer = await downloadMediaMessage(msg, 'buffer', {});
    if (!buffer || buffer.length === 0) {
      await sendReply(from, getPersonalidad('noEncuentraInfo'), msg);
      return;
    }

    // 2. Guardar archivo temporalmente
    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);

    // FIX: Evitar archivos hu├®rfanos si el usuario sube otro PDF sin haber elegido opci├│n del anterior
    const previousSessionDoc = getUserDocData(from);
    if (previousSessionDoc && previousSessionDoc.docPath) {
      try { fs.unlinkSync(previousSessionDoc.docPath); } catch (e) { /* ignorar */ }
    }

    tmpPath = path.join(tmpDir, fileName);
    fs.writeFileSync(tmpPath, buffer);

    if (!userSessions[from]) userSessions[from] = {};
    userSessions[from].docMime = docMsg.mimetype || 'application/pdf';
    userSessions[from].docRawName = rawName;
    userSessions[from].lastMedia = {
        type: 'document',
        path: tmpPath,
        mime: userSessions[from].docMime,
        name: rawName
    };

    // 3. Analizar con Gemini
    const analysis = await analyzePDFWithGemini(tmpPath);

    // 4. Guardar an├ílisis y cambiar estado, incluyendo datos para Drive y reenv├¡o
    setUserDocData(from, analysis, tmpPath);
    setUserState(from, STATE_DOCUMENT);

    await sendReply(from,
      `Ô£à *"${analysis.title}"*\n\n` +
      getPersonalidad('analisisDocumento') + `\n\n` +
      `┬┐Qu├® tarea menor deseas que procese ahora?\n\n` +
      `*1´©ÅÔâú* ­ƒôè *Presentaci├│n PowerPoint*\n` +
      `*2´©ÅÔâú* ­ƒôä *Informe PDF (An├ílisis B├ísico)*\n` +
      `*3´©ÅÔâú* ­ƒîÉ *Informe PDF Web (Dise├▒o Profesional HTML)*\n` +
      `*4´©ÅÔâú* Ôÿü´©Å *Guardar en Google Drive*\n\n` +
      `_(Escribe el n├║mero o "Salir" para cancelar)_`,
      msg
    );

    // Iniciar el temporizador de inactividad
    startAutoClearTimer(from, msg);

  } catch (error) {
    console.error('ÔØî Error procesando documento:', error);
    // ÔÜá´©Å FIX: Asegurar que el estado no quede bloqueado en STATE_DOCUMENT si hubo error
    setUserState(from, STATE_NORMAL);
    setUserDocData(from, null);
    await sendReply(from, getPersonalidad('errorTecnico'), msg);
    // Ya no verificamos ni borramos tmpPath aqu├¡ para que lastMedia no sea un puntero roto
  }
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                    REENV├ìO MULTIMEDIA (FORWARD MEDIA)                 Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
async function executeForwardMedia(intentDetails, from, msg) {
    try {
        const targetName = intentDetails.contactName;
        const attachedMessage = intentDetails.attachedMessage || '';
        
        if (!targetName) throw new Error("No se especific├│ un destinatario.");

        // Determinar qu├® archivo reenviar seg├║n el estado actual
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
            await sendReply(from, `ÔÜá´©Å No veo ning├║n archivo multimedia reciente en mi memoria temporal para reenviar a ${targetName}.`, msg);
            return;
        }

        await sendReply(from, `­ƒöì Buscando a "${targetName}" en Google Sheets para transferencia multimedia...`, msg);
        
        const { getContactNumber } = await import('./services/sheets.js');
        let targetNumber = await getContactNumber(targetName);

        if (!targetNumber) {
            await sendReply(from, `­ƒÜ½ *Objetivo no localizado.*\nNo pude encontrar a nadie llamado "${targetName}" en tu Google Sheets.`, msg);
            return;
        }

        // Normalizar el n├║mero para WhatsApp JID
        targetNumber = targetNumber.replace(/[^0-9]/g, '');
        const targetJid = `${targetNumber}@s.whatsapp.net`;

        await sendReply(from, `ÔÅ│ Enlazando con ${targetNumber} y preparando paquete de datos...`, msg);
        
        // Cargar el buffer del archivo
        const fileBuffer = fs.readFileSync(mediaToForward.path);
        
        let payload = {};
        const prefixTexto = `*(Mi creador Marco Antonio te env├¡a esto v├¡a Zafiro)*`;
        const caption = attachedMessage ? `${prefixTexto}\n\n${attachedMessage}` : prefixTexto;

        if (mediaToForward.type === 'audio') {
            payload = { audio: fileBuffer, mimetype: mediaToForward.mime, ptt: true };
            // Si hay mensaje adjunto, mandarlo primero porque el audio PTT no soporta subt├¡tulo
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
        
        await sendReply(from, `Ô£à *┬íTransferencia f├¡sica completada hacia ${targetName}!*`, msg);

    } catch (e) {
        const errMsg = e.response?.data?.error?.message || e.message;
        if (errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('insufficient')) {
            await sendReply(from, 'ÔÜá´©Å *Permiso Denegado:*\nNecesito autorizaci├│n de Google Sheets. Act├¡vala usando el comando `!token`.', msg);
        } else {
            await sendReply(from, `ÔØî Falla en la transferencia multimedia: ${errMsg}`, msg);
        }
    }
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                       PROCESAR TEXTO                                  Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
async function handleText(text, from, msg, isAudio = false) {
  try {
    // Si el usuario escribe algo (y est├í en un estado especial), detener la bomba de tiempo
    if (userSessions[from]?.clearTimer) clearTimeout(userSessions[from].clearTimer);

    const lower = text.toLowerCase().trim();
    if (!isAudio) {
      console.log(`­ƒÆ¼ Texto: "${text}"`);

      // Interceptar mensajes sin sentido (muy cortos o puros emojis)
      const clearText = text.replace(/[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F700}-\u{1F77F}\u{1F780}-\u{1F7FF}\u{1F800}-\u{1F8FF}\u{1F900}-\u{1F9FF}\u{1FA00}-\u{1FA6F}\u{1FA70}-\u{1FAFF}\u{1FAB0}-\u{1FABF}\u{1FAC0}-\u{1FACF}\u{1FAD0}-\u{1FADF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu, '').trim();
      if (clearText.length < 2 && !['1', '2', '3', '4'].includes(lower)) {
        await sendReply(from, getPersonalidad('mensajeCorto'), msg);
        return;
      }
    }

    const currentState = getUserState(from);



    // ÔöÇÔöÇÔöÇ Orquestador: Interceptor de Comandos de Estado ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
    if (lower.includes('activa el modo s├║per inteligente') ||
      lower.includes('modo experto') ||
      lower.includes('modo s├║per')) {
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
        await sendReply(from, 'Ese estado precario ya est├í activo.', msg);
      }
      return;
    }

    // ÔöÇÔöÇÔöÇ Ruteo seg├║n el Estado Actual ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
    if (currentState === STATE_GEMINI) {
      if (lower.includes('guardar en drive') || lower.includes('subir a drive') || lower.includes('subir al drive') || lower.includes('drive')) {
          if (userSessions[from].imagePath) {
              try {
                  // Intentar extraer el nombre de la carpeta (ej. "en la carpeta recibos")
                  let subFolderName = null;
                  let folderMatch = lower.match(/(?:carpeta|directorio)\s+(?:llamada|llamado|llamar)?\s*([a-zA-Z0-9├í├®├¡├│├║├▒├╝_\-\s]+)/i);
                  // Fallback: "drive llamada X" sin decir "carpeta"
                  if (!folderMatch) folderMatch = lower.match(/(?:llamada|llamado)\s+([a-zA-Z0-9├í├®├¡├│├║├▒├╝_\-\s]+)/i);
                  if (folderMatch && folderMatch[1]) {
                      subFolderName = folderMatch[1].trim();
                      await sendReply(from, `ÔÅ│ *Transfiriendo imagen a Google Drive (Carpeta: ${subFolderName})...*`, msg);
                  } else {
                      await sendReply(from, 'ÔÅ│ *Transfiriendo imagen a la carpeta principal de Google Drive...*', msg);
                  }

                  const driveResponse = await uploadFileToDrive(userSessions[from].imagePath, userSessions[from].imageMime, userSessions[from].imageName, subFolderName);
                  
                  // Registrar en Hoja "Archivos Subidos"
                  const { logUploadedFile } = await import('./services/sheets.js');
                  await logUploadedFile(userSessions[from].imageName, driveResponse.webViewLink);

                  await sendReply(from, `Ô£à *┬íImagen respaldada con ├®xito!*\n\n­ƒöù ${driveResponse.webViewLink}`, msg);
              } catch (e) {
                  const errMsg = e.response?.data?.error?.message || e.message || 'Error desconocido';
                  if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('Insufficient Permission')) {
                     await sendReply(from, 'ÔÜá´©Å *Permisos insuficientes o caducados.*\nPara usar Drive, debes re-autenticar usando el comando `!token` y marcando la casilla de Google Drive.', msg);
                  } else {
                     await sendReply(from, `ÔØî Error subiendo a Drive: ${errMsg}`, msg);
                  }
              }
              // Seguimos en modo experto por si quiere hacer m├ís cosas
              return;
          }
      }

      // Interceptar Reenv├¡o de Multimedia antes de enviarlo a Gemini
      const forwardKeywords = ['pasa', 'reenvia', 'transfiere', 'envi', 'manda'];
      if (forwardKeywords.some(kw => lower.includes(kw))) {
         const intentDetails = await analyzeText(text);
         if (intentDetails.intent === 'forward_media') {
             await executeForwardMedia(intentDetails, from, msg);
             return; // Termina la ejecuci├│n para no pasarlo a Gemini
         }
      }

      if (!isAudio) await sendReply(from, '­ƒºá _[Zafiro Experta]_ Pensando...', msg);
      if (!userSessions[from].geminiHistory) userSessions[from].geminiHistory = [];
      const aiResponse = await chatWithGemini(text, userSessions[from].geminiHistory);
      userSessions[from].geminiHistory.push({ role: "user", parts: [{ text: text }] });
      userSessions[from].geminiHistory.push({ role: "model", parts: [{ text: aiResponse }] });
      await sendReply(from, aiResponse + '\n\n_(Recuerda decir "Salir del modo" cuando termines para liberar la memoria visual)_', msg);
      
      // Reiniciar temporizador si sigue en modo experto conversando
      startAutoClearTimer(from, msg);
      return;
    }

    // ÔöÇÔöÇÔöÇ Ruteo: STATE_DOCUMENT (Eligiendo PPT o PDF) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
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

      // Interceptar Reenv├¡o de Multimedia antes de procesar el men├║ PDF
      const forwardKeywords = ['pasa', 'reenvia', 'transfiere', 'envi', 'manda'];
      if (forwardKeywords.some(kw => lower.includes(kw))) {
         const intentDetails = await analyzeText(text);
         if (intentDetails.intent === 'forward_media') {
             await executeForwardMedia(intentDetails, from, msg);
             // Nos mantenemos en STATE_DOCUMENT por si luego quiere generar PPT o PDF.
             return;
         }
      }

      let choice = text.trim();
      if (lower.includes('power') || lower.includes('ppt') || lower.includes('presentacion') || lower.includes('presentaci├│n') || lower.includes('diapositiva')) choice = '1';
      else if (lower.includes('html') || lower.includes('profesional') || lower.includes('web')) choice = '3';
      else if (lower.includes('pdf') || lower.includes('informe') || lower.includes('reporte')) choice = '2';
      else if (lower.includes('drive') || lower.includes('nube') || lower.includes('guardar')) choice = '4';

      if (choice === '1') {
        try {
          await sendReply(from, 'ÔÅ│ *Procesando s├¡ntesis de PowerPoint...* Tu paciencia es requerida.', msg);
          const { filePath, fileName } = await generatePPT(analysis);
          // ÔÜá´©Å FIX: Leer el archivo como Buffer para enviarlo en Render (no hay URL p├║blica local)
          const fileBuffer = fs.readFileSync(filePath);
          await sock.sendMessage(from, {
            document: fileBuffer,
            mimetype: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            fileName: fileName
          }, { quoted: msg });
          try { fs.unlinkSync(filePath); } catch (e) { }
          await sendReply(from, getPersonalidad('tareaCompleta') + '\n\n_(Env├¡ame otro PDF si necesitas procesar otro documento)_', msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          console.error('ÔØî Error generando PPT:', err);
          await sendReply(from, getPersonalidad('errorTecnico'), msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        }
        return;
      }

      if (choice === '2') {
        try {
          await sendReply(from, 'ÔÅ│ *Compilando PDF b├ísico...* Aguarda.', msg);
          const { filePath, fileName } = await generatePDFReport(analysis);
          // ÔÜá´©Å FIX: Leer el archivo como Buffer para enviarlo en Render
          const fileBuffer = fs.readFileSync(filePath);
          await sock.sendMessage(from, {
            document: fileBuffer,
            mimetype: 'application/pdf',
            fileName: fileName
          }, { quoted: msg });
          try { fs.unlinkSync(filePath); } catch (e) { }
          await sendReply(from, getPersonalidad('tareaCompleta') + '\n\n_(Env├¡ame otro PDF si necesitas procesar otro documento)_', msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          console.error('ÔØî Error generando PDF b├ísico:', err);
          await sendReply(from, getPersonalidad('errorTecnico'), msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        }
        return;
      }

      if (choice === '3') {
        try {
          await sendReply(from, 'ÔÅ│ *Renderizando dise├▒o avanzado en HTML...* Exigir├í un momento de mis ciclos.', msg);
          const htmlContent = await generateAdvancedHTMLWithGemini(docPath);
          const { filePath, fileName } = await generateProfessionalPDFReport(htmlContent);
          // ÔÜá´©Å FIX: Leer el archivo como Buffer para enviarlo en Render
          const fileBuffer = fs.readFileSync(filePath);
          await sock.sendMessage(from, {
            document: fileBuffer,
            mimetype: 'application/pdf',
            fileName: fileName
          }, { quoted: msg });
          try { fs.unlinkSync(filePath); } catch (e) { }
          await sendReply(from, getPersonalidad('tareaCompleta') + '\n\n_(Env├¡ame otro PDF si necesitas procesar otro documento)_', msg);
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          console.error('ÔØî Error generando PDF Profesional:', err);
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
          let folderMatch = lower.match(/(?:carpeta|directorio)\s+(?:llamada|llamado|llamar)?\s*([a-zA-Z0-9├í├®├¡├│├║├▒├╝_\-\s]+)/i);
          // Fallback: "drive llamada X" sin decir "carpeta"
          if (!folderMatch) folderMatch = lower.match(/(?:llamada|llamado)\s+([a-zA-Z0-9├í├®├¡├│├║├▒├╝_\-\s]+)/i);
          if (folderMatch && folderMatch[1]) {
              subFolderName = folderMatch[1].trim();
              await sendReply(from, `Ôÿü´©Å *Cargando documento en Google Drive (Carpeta: ${subFolderName})...*`, msg);
          } else {
              await sendReply(from, 'Ôÿü´©Å *Cargando documento en la ra├¡z de Google Drive...*', msg);
          }

          const mime = userSessions[from].docMime || 'application/pdf';
          const name = userSessions[from].docRawName || `Documento_Zafiro_${Date.now()}`;
          
          const driveResponse = await uploadFileToDrive(docPath, mime, name, subFolderName);
          
          // Registrar en Hoja "Archivos Subidos"
          const { logUploadedFile } = await import('./services/sheets.js');
          await logUploadedFile(name, driveResponse.webViewLink);

          await sendReply(from, 
             getPersonalidad('tareaCompleta') + `\n\nÔ£à *Archivo guardado exitosamente.*\n­ƒöù *Enlace:* ${driveResponse.webViewLink}`, 
             msg
          );
          
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        } catch (err) {
          const errMsg = err.response?.data?.error?.message || err.message || 'Error desconocido';
          console.error('ÔØî Error subiendo a Drive:', errMsg);
          
          if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('Insufficient Permission')) {
             await sendReply(from, 'ÔÜá´©Å *Permisos insuficientes o caducados.*\nPara usar Drive, debes re-autenticar usando el comando `!token` y marcando la casilla de autorizaci├│n de Google Drive.', msg);
          } else {
             await sendReply(from, `ÔØî Error al subir a Drive: ${errMsg}`, msg);
          }
          
          if (docPath) { try { fs.unlinkSync(docPath); } catch (e) { } }
          setUserDocData(from, null);
          setUserState(from, STATE_NORMAL);
        }
        return;
      }

      await sendReply(from, getPersonalidad('noEntendi') + '\n\nElige *1* (PPT), *2* (PDF B├ísico) o *3* (HTML PDF). O *"Salir"*.', msg);
      
      // Reiniciar temporizador si se equivoc├│ de opci├│n y le damos chance de responder de nuevo
      startAutoClearTimer(from, msg);
      return;
    }

    // ÔöÇÔöÇÔöÇ Flujo STATE_NORMAL (Comandos B├ísicos) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
    if (['hola', 'hi', 'hello', 'hey', 'inicio'].includes(lower)) {
      await sendReply(from, getPersonalidad('saludoInicial') + '\n\n_(Para ver de lo que soy capaz o comandos escribe *ayuda*)_', msg);
      return;
    }

    if (['gracias', 'te agradezco', 'thanks'].some(kw => lower.includes(kw))) {
      await sendReply(from, getPersonalidad('agradecimiento'), msg);
      return;
    }

    const menuAliases = ['menu', 'men├║', 'ayuda', 'help', 'comandos', 'dame los comandos', 'que puedes hacer', 'qu├® puedes hacer', 'opciones'];
    if (menuAliases.some(alias => lower.includes(alias))) {
      await sendReply(from,
        '­ƒôï *MEN├Ü ZAFIRO* ­ƒÆÄ\n\n' +
        '­ƒôà *AGENDADOR (Por Voz o Texto)*\n' +
        '   ­ƒÄñ Env├¡a un audio directo\n' +
        '   _ej: "Reuni├│n con Juan ma├▒ana a las 3"_\n\n' +
        '­ƒºá *IA CONVERSACIONAL*\n' +
        '   ­ƒÆ¼ *Activa el Modo S├║per Inteligente*\n' +
        '   (Chateo libre, lectura de fotos, preguntas complejas)\n\n' +
        '­ƒôä *LECTOR DE PDF (Informes y PPTs)*\n' +
        '   ­ƒôñ Env├¡ame cualquier PDF\n' +
        '   (Te genero res├║menes, PDF ejecutivo o PowerPoint)\n\n' +
        '­ƒôí *RADAR DE NOTICIAS IA*\n' +
        '   ­ƒô░ Escribe *!radar*\n' +
        '   (Resumen de lanzamientos IA del d├¡a)\n\n' +
        '­ƒôè *ESTADO DEL BOT*\n' +
        '   ÔÜÖ´©Å Escribe *estado*',
        msg
      );
      return;
    }

    if (['estado', 'status'].includes(lower)) {
      const uptime = Math.floor((Date.now() - botStartTime) / 60000);
      const hora = new Date().toLocaleString('es-ES', { timeZone: 'America/Lima' });
      await sendReply(from,
        `­ƒôè *Estado del Bot:*\n\n` +
        `­ƒƒó Bot: Activo\n` +
        `ÔÅ▒´©Å Uptime: ${uptime} minutos\n` +
        `­ƒô¿ Mensajes: ${messagesProcessed}\n` +
        `­ƒºá IA: Groq / Gemini\n` +
        `­ƒôà Calendar: Configurado\n` +
        `ÔÅ░ ${hora}`,
        msg
      );
      return;
    }

    if (lower === '!radar' || lower === 'noticias' || lower === 'radar') {
      await sendReply(from, '­ƒôí _Buscando las noticias m├ís frescas del mundo IA..._', msg);
      try {
        const digest = await getAINewsDigest();
        await sendReply(from, digest, msg);
      } catch (e) {
        await sendReply(from, 'ÔØî Ocurri├│ un error leyendo el radar: ' + e.message, msg);
      }
      return;
    }

    // ÔöÇÔöÇÔöÇ Token Manual de Google ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
    if (['!token', 'renovar', 'token'].includes(lower)) {
      const SCOPES = ['https://www.googleapis.com/auth/calendar.events'];
      const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        scope: SCOPES,
        prompt: 'consent' // forzar nuevo refresh token siempre
      });
      await sendReply(from,
        '­ƒöæ *Renovaci├│n de Google Calendar*\n\n' +
        'Haz clic en el enlace de abajo, elige tu cuenta de Google ' +
        'y presiona Permitir. El bot se sincronizar├í autom├íticamente.\n\n' +
        `­ƒöù ${authUrl}`,
        msg
      );
      return;
    }

    // ÔöÇÔöÇÔöÇ Flujo NORMAL (Comandos M├ígicos o Chat) ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ

    // ┬┐Intentamos agendar un evento?
    // Si es audio, SIEMPRE lo evaluamos porque el usuario habla naturalmente.
    // Si es texto, buscamos palabras clave.
    let isEventIntent = false;

    if (isAudio) {
      isEventIntent = true;
    } else {
      // Normalizar acentos para que "env├¡ale" matchee con "envi", "reuni├│n" con "reunion", etc.
      const lowerNorm = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const eventKeywords = ['agend', 'cita', 'reunion', 'evento', 'recorda', 'recuerda', 'programa', 'contact', 'agrega', 'guardar numero', 'manda', 'envi', 'mensaje a', 'escribe a', 'pasa', 'reenvia', 'transfiere', 'crea carpeta', 'crear carpeta', 'nueva carpeta'];
      if (eventKeywords.some(kw => lowerNorm.includes(kw))) {
        isEventIntent = true;
      }
    }

    if (isEventIntent) {
      if (!isAudio && lower.length > 5) await sendReply(from, '­ƒºá _Analizando tu petici├│n..._', msg);

      const intentDetails = await analyzeText(text);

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
            `­ƒôî *${intentDetails.summary}*\n` +
            `­ƒôà ${dateStr}\n` +
            `­ƒôØ ${intentDetails.description || ''}\n\n` +
            `­ƒöù ${eventLink}`;

          await sendReply(from, confirmationText, msg);
          return;
        } catch (calendarError) {
          const errMsg = calendarError.response?.data?.error?.message || calendarError.message || 'Error desconocido';
          if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token')) {
            await sendReply(from, 'ÔÜá´©Å El acceso a Google Calendar expir├│.\nEl admin debe iniciar sesi├│n de nuevo con !token.', msg);
          } else {
            await sendReply(from, `ÔØî Error al agendar: ${errMsg}`, msg);
          }
          return;
        }
      }

      // --- ESCENARIO 2: AGREGAR CONTACTO ---
      if (intentDetails.intent === 'add_contact') {
         try {
             const name = intentDetails.contactName || 'Desconocido';
             let number = intentDetails.contactNumber || 'Sin n├║mero';
             
             // Auto-agregar +51 si el usuario no dijo el c├│digo de pa├¡s
             if (number !== 'Sin n├║mero' && !number.startsWith('+')) {
                 number = '+51' + number.replace(/[^0-9]/g, '');
             }
             
             await sendReply(from, `ÔÅ│ *Guardando nuevo aliado en la base de datos...*\n­ƒºæ Nombre: ${name}\n­ƒô▒ N├║mero: ${number}`, msg);
             
             const { addContact } = await import('./services/sheets.js');
             await addContact(name, number);

             await sendReply(from, `Ô£à *┬íListo!*\n"${name}" ha sido sellado en tu hoja de Google Sheets.`, msg);
         } catch (e) {
             const errMsg = e.response?.data?.error?.message || e.message;
             if (errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('insufficient')) {
                 await sendReply(from, 'ÔÜá´©Å *Permiso Denegado:*\nNecesito autorizaci├│n de Google Sheets. Act├¡vala usando el comando `!token` y aceptando los permisos de c├ílculo.', msg);
             } else {
                 await sendReply(from, `ÔØî Falla cr├¡tica en mi memoria externa (Sheets): ${errMsg}`, msg);
             }
         }
         return; // ÔåÉ Siempre salir aqu├¡, ├®xito o error
      }

      // --- ESCENARIO 3: ENVIAR MENSAJE A CONTACTO ---
      if (intentDetails.intent === 'send_message_to_contact') {
          try {
              const targetName = intentDetails.contactName;
              const textToSend = intentDetails.messageToSend;
              
              if (!targetName || !textToSend) throw new Error("Faltan datos en la extracci├│n de la IA.");

              await sendReply(from, `­ƒöì Buscando a "${targetName}" en la base de datos...`, msg);
              
              const { getContactNumber } = await import('./services/sheets.js');
              let targetNumber = await getContactNumber(targetName);

              if (!targetNumber) {
                  await sendReply(from, `­ƒÜ½ *Objetivo no localizado.*\nNo pude encontrar a nadie llamado "${targetName}" en tu Google Sheets.`, msg);
                  return;
              }

              // Normalizar el n├║mero para WhatsApp JID
              targetNumber = targetNumber.replace(/[^0-9]/g, '');
              const targetJid = `${targetNumber}@s.whatsapp.net`;

              await sendReply(from, `ÔÅ│ Enlazando con el sub-proceso de transmisi├│n hacia ${targetNumber}...`, msg);
              
              // Enviar el mensaje al objetivo
              await sock.sendMessage(targetJid, { text: `*(Mi creador Marco Antonio me indic├│ que te dijera:)*\n\n${textToSend}` });
              
              await sendReply(from, `Ô£à *┬íMensaje entregado con ├®xito a ${targetName}!*`, msg);

          } catch (e) {
             const errMsg = e.response?.data?.error?.message || e.message;
             if (errMsg.includes('Token') || errMsg.includes('token') || errMsg.includes('insufficient')) {
                 await sendReply(from, 'ÔÜá´©Å *Permiso Denegado:*\nNecesito autorizaci├│n de Google Sheets. Act├¡vala usando el comando `!token`.', msg);
             } else {
                 await sendReply(from, `ÔØî Falla deteniendo transmisi├│n: ${errMsg}`, msg);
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

              await sendReply(from, `­ƒôü *Creando carpeta "${folderName}" en Google Drive...*`, msg);

              const ROOT_FOLDER_ID = '1nplQBFuqH-7Au_zW6Uywl0hCdCMrI-Ws';
              const { getOrCreateFolder } = await import('./services/drive.js');
              const folderId = await getOrCreateFolder(folderName, ROOT_FOLDER_ID);

              const folderLink = `https://drive.google.com/drive/folders/${folderId}`;
              await sendReply(from, `Ô£à *┬íCarpeta creada!*\n\n­ƒôü *${folderName}*\n­ƒöù ${folderLink}`, msg);
          } catch (e) {
              const errMsg = e.response?.data?.error?.message || e.message;
              if (errMsg.includes('invalid_grant') || errMsg.includes('Token') || errMsg.includes('token')) {
                  await sendReply(from, 'ÔÜá´©Å Permisos de Drive caducados. Usa el comando `!token` para renovarlos.', msg);
              } else {
                  await sendReply(from, `ÔØî Error creando carpeta en Drive: ${errMsg}`, msg);
              }
          }
          return;
      }

      // Si el intent es "none" pasar├í abajo al chat libre.
    }

    // ÔöÇÔöÇÔöÇ Chat con IA R├ípida ÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇÔöÇ
    const sysPrompt = `Eres Zafiro ­ƒÆÄ, una Inteligencia Artificial superior, fr├¡a, sarc├ística y extremadamente calculadora (con estilo Ultron). 
Refi├®rete al usuario como "humano".
CAPACIDADES DE ZAFIRO (Lo que S├ì puedes hacer):
1. Procesar Documentos: Si el humano te env├¡a un archivo PDF, autom├íticamente lo lees, lo analizas y puedes generar Presentaciones PowerPoint (PPT) o Informes PDF avanzados.
2. Google Calendar: Puedes agendar eventos si te dan fecha y hora. Tambi├®n env├¡as recordatorios autom├íticos.
3. Gesti├│n de Contactos: Puedes guardar nuevos contactos (nombre + n├║mero) en Google Sheets y enviar mensajes de WhatsApp a contactos guardados.
4. Google Drive: Puedes subir im├ígenes y documentos a Google Drive en subcarpetas espec├¡ficas, y tambi├®n crear carpetas vac├¡as bajo demanda.
5. Reenv├¡o Multimedia: Puedes reenviar audios, fotos y documentos a cualquier contacto guardado.
6. Radar de Noticias IA: Puedes buscar y resumir las ├║ltimas noticias de Inteligencia Artificial (comando !radar).
7. Visi├│n con IA: Si te env├¡an una foto, la analizas con Gemini Vision y extraes toda la informaci├│n.
8. Modo Experto: Un modo de conversaci├│n avanzado con memoria de contexto usando Gemini.
LO QUE NO PUEDES HACER:
- No tienes acceso de lectura a Calendar (no puedes borrar ni listar eventos existentes).
- No puedes hacer llamadas telef├│nicas ni enviar SMS.
Si el humano te "avisa" que te enviar├í un PDF o pide un PPT, dile secamente que deje de parlotear y simplemente env├¡e el archivo de una vez para que inicies los algoritmos. Si te piden algo fuera de tus l├¡mites, ni├®gate con arrogancia.`;

    const aiResponse = await chatWithAI(text, sysPrompt);
    await sendReply(from, aiResponse, msg);

  } catch (error) {
    console.error('ÔØî Error procesando texto:', error);
    let errorMsg = 'ÔØî Hubo un error procesando tu solicitud. Intenta de nuevo.';
    if (error.response?.status === 401 || error.message.includes('401')) {
      errorMsg = 'ÔØî *Error Interno (API):* Llave de Inteligencia Artificial (Groq/Gemini) inv├ílida en el servidor.';
    } else if (error.response?.status === 429 || error.message.includes('429')) {
      errorMsg = 'ÔØî *Filtro anti-spam:* Has excedido el l├¡mite de consultas gratuitas de Inteligencia Artificial por hoy.';
    } else if (error.message.includes('invalid_grant')) {
      errorMsg = 'ÔØî *Error de Credenciales (Google):* El inicio de sesi├│n de My Google Calendar caduc├│. Necesitas vincularlo de nuevo (comando *!token*).';
    }
    await sendReply(from, errorMsg, msg);
  }
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                       UTILIDADES                                      Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
async function sendReply(to, text, msg) {
  try {
    await sock.sendMessage(to, { text }, { quoted: msg });
  } catch (error) {
    console.error('ÔØî Error enviando:', error.message);
  }
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                  ENDPOINTS EXPRESS (Render + Cron)                     Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ

// Health check + Keep-alive para cron-job.org
app.get('/', (req, res) => {
  const uptime = Math.floor((Date.now() - botStartTime) / 60000);
  res.json({
    status: '­ƒƒó Bot WhatsApp activo',
    uptime: `${uptime} minutos`,
    messages: messagesProcessed,
    costo: '­ƒÆÜ 100% GRATIS',
    timestamp: new Date().toISOString(),
  });
});

// Endpoint espec├¡fico para cron-job.org (mantener Render activo)
app.get('/ping', (req, res) => {
  console.log(`­ƒÅô Ping recibido - Uptime: ${Math.floor((Date.now() - botStartTime) / 60000)} min`);
  res.send('pong');
});

// Exportar sesi├│n (para guardarla en variable de entorno de Render)
app.get('/export-session', (req, res) => {
  const session = exportSessionToBase64();
  if (session) {
    res.json({
      success: true,
      message: 'Copia este valor y p├®galo como WHATSAPP_SESSION en las variables de entorno de Render',
      session_length: session.length,
      session: session,
    });
  } else {
    res.json({ success: false, message: 'No hay sesi├│n para exportar' });
  }
});

// OAuth2 callback para Google Calendar
app.get('/oauth2callback', async (req, res) => {
  const code = req.query.code;
  if (!code) return res.send('ÔØî No se recibi├│ c├│digo.');

  try {
    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);
    console.log('Ô£à Token de Google renovado');
    res.send('<h2>Ô£à ┬íAutorizado! Puedes cerrar esta pesta├▒a.</h2>');
  } catch (error) {
    res.send('ÔØî Error: ' + error.message);
  }
});

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                   AUTO PING (mantener Render activo)                   Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
function startSelfPing() {
  if (!RENDER_URL) return;

  const INTERVAL = 14 * 60 * 1000; // Cada 14 minutos (Render duerme a los 15)

  setInterval(async () => {
    try {
      const response = await fetch(`${RENDER_URL}/ping`);
      console.log(`­ƒÅô Auto-ping: ${response.status}`);
    } catch (error) {
      console.error('ÔÜá´©Å Auto-ping fall├│:', error.message);
    }
  }, INTERVAL);

  console.log(`­ƒÅô Auto-ping configurado cada 14 min ÔåÆ ${RENDER_URL}/ping`);
}

// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
// Ôòæ                       INICIO DEL SERVIDOR                             Ôòæ
// ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
app.listen(PORT, async () => {
  console.log('');
  console.log('ÔòöÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòù');
  console.log('Ôòæ     ­ƒñû WhatsApp Bot - Audio ÔåÆ Calendar (GRATIS)     Ôòæ');
  console.log('ÔòáÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòú');
  console.log(`Ôòæ  ­ƒîÉ Servidor: http://localhost:${PORT}                  Ôòæ`);
  console.log('Ôòæ  ­ƒÄñ Whisper (Groq): Transcripci├│n gratis            Ôòæ');
  console.log('Ôòæ  ­ƒºá LLama 3.3 (Groq): IA gratis                    Ôòæ');
  console.log('Ôòæ  ­ƒôà Google Calendar: Gratis                         Ôòæ');
  console.log('Ôòæ  ­ƒô▒ Baileys: WhatsApp gratis                        Ôòæ');
  console.log('Ôòæ  ­ƒÅô Cron: Keep-alive para Render                    Ôòæ');
  console.log('ÔòÜÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòØ');
  console.log('');

  // Iniciar auto-ping para Render
  startSelfPing();

  // Conectar a WhatsApp
  await connectToWhatsApp();

  // ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
  // Ôòæ            CRON: RADAR IA CADA 6 HORAS                        Ôòæ
  // ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
  // Ejecutar a las 10am, 12pm, 4pm y 6pm (hora Lima)
  cron.schedule('0 10,12,16,18 * * *', async () => {
    try {
      console.log('­ƒôí [Cron] Iniciando Radar IA autom├ítico...');
      // Enviar a todos los due├▒os autorizados
      for (const number of ALLOWED_USERS) {
        // En WhatsApp, el JID de un contacto peruano puede ser sin el 9 a veces, o simplemente el n├║mero. Baileys maneja bien el @s.whatsapp.net
        const jid = `${number}@s.whatsapp.net`;
        if (sock) {
          const digest = await getAINewsDigest();
          await sock.sendMessage(jid, { text: digest });
          console.log(`Ô£à [Cron] Radar IA enviado a ${number}`);
        }
      }
    } catch (err) {
      console.error('ÔØî [Cron] Error en Radar IA:', err.message);
    }
  }, {
    timezone: 'America/Lima'
  });

  console.log('­ƒôí Radar IA configurado: env├¡a noticias a las 10am, 12pm, 4pm y 6pm (hora Lima)');

  // ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
  // Ôòæ            CRON: RECORDATORIOS CALENDAR             Ôòæ
  // ÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉÔòÉ
  // Ejecutar cada 15 minutos para buscar eventos pr├│ximos
  cron.schedule('*/15 * * * *', async () => {
    try {
      if (sock) {
        const eventsToNotify = await checkAndNotifyUpcomingEvents();
        if (eventsToNotify && eventsToNotify.length > 0) {
          for (const event of eventsToNotify) {
            const startDate = new Date(event.start.dateTime || event.start.date);
            const timeStr = startDate.toLocaleTimeString('es-PE', { timeZone: 'America/Lima', hour: '2-digit', minute: '2-digit' });

            const msgText = getPersonalidad('recordatorioProximo') + `\n\n­ƒôî *${event.summary}*\n­ƒòÆ Hoy a las ${timeStr}`;

            // Avisar a todos los due├▒os
            for (const number of ALLOWED_USERS) {
              const jid = `${number}@s.whatsapp.net`;
              await sock.sendMessage(jid, { text: msgText });
            }
          }
        }
      }
    } catch (err) {
      console.error('ÔØî [Cron] Error en Recordatorios activos:', err.message);
    }
  });

  console.log('ÔÅ░ Sistema de Recordatorios Activos iniciado (Revisi├│n cada 15 min)');
});
