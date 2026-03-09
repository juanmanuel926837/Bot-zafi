import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestWaWebVersion } from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import fs from 'fs';
import path from 'path';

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
        console.error('Error exportando sesión:', error.message);
        return null;
    }
}

async function startLogin() {
    // 🧹 Destruir cualquier rastro de sesiones viejas para obligar a un nuevo QR
    const sessionPath = './auth_session';
    if (fs.existsSync(sessionPath)) {
        fs.rmSync(sessionPath, { recursive: true, force: true });
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);

    console.log('🔄 Extrayendo última versión de WhatsApp Web...');
    let version;
    try {
        const versionInfo = await fetchLatestWaWebVersion({});
        version = versionInfo.version;
        console.log(`📱 WhatsApp Web versión: ${version}`);
    } catch (e) {
        version = [2, 3000, 1015901307];
        console.log('⚠️ Usando versión por defecto:', version);
    }

    const sock = makeWASocket({
        auth: state,
        version,
        printQRInTerminal: false,
        logger: pino({ level: 'silent' }),
        browser: ['Zafiro Login Facil', 'Chrome', '1.0.0'],
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            console.log('\n\n======================================================');
            console.log('   📱 ESCANEA ESTE CÓDIGO QR DESDE TU WHATSAPP');
            console.log('   WhatsApp -> Dispositivos vinculados -> Vincular');
            console.log('======================================================\n');
            qrcode.generate(qr, { small: true });
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            if (statusCode !== DisconnectReason.loggedOut) {
                startLogin();
            } else {
                console.log('❌ Sesión cerrada intencionalmente.');
                process.exit(1);
            }
        }

        if (connection === 'open') {
            console.log('\n======================================================');
            console.log('✅ ¡WHATSAPP CONECTADO CON ÉXITO!');
            console.log('⏳ Creando tu Llave Gigante para Render...');

            // Esperar 3 segundos para asegurar que los archivos se crearon en el disco duro
            setTimeout(() => {
                const base64Session = exportSessionToBase64();
                if (base64Session) {
                    fs.writeFileSync('EL_LINK_PARA_RENDER.txt', base64Session);
                    console.log('\n✅ PASE CREADO CORRECTAMENTE.');
                    console.log('📂 Se ha creado un archivo llamado "EL_LINK_PARA_RENDER.txt" en esta misma carpeta.');
                    console.log('🔑 Ábrelo, copia TODO EL TEXTO GIGANTE, ve a RENDER y pégalo en la variable WHATSAPP_SESSION.');
                    console.log('======================================================\n');
                    console.log('¡Ya puedes presionar la X para cerrar esta pantalla negra!');

                    // Ya no matamos el proceso enseguida para que el usuario pueda leer
                    setInterval(() => { }, 1000000);
                } else {
                    console.log('❌ Hubo un error al generar el pase.');
                    process.exit(1);
                }
            }, 3000);
        }
    });
}

startLogin();
