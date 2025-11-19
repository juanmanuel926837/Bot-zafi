import makeWASocket, { useMultiFileAuthState, DisconnectReason } from "@whiskeysockets/baileys";
import qrcode from "qrcode-terminal";

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState("./auth_info");
  
  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: true,
  });

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", ({ connection, qr }) => {
    if (qr) {
      console.log("Escanea este QR:");
      qrcode.generate(qr, { small: true });
    }
    if (connection === "open") console.log("Bot conectado 🎉");
  });

  sock.ev.on("messages.upsert", async (m) => {
    const msg = m.messages[0];
    if (!msg.message) return;

    const from = msg.key.remoteJid;
    const text = msg.message.conversation || msg.message.extendedTextMessage?.text;

    if (text?.toLowerCase() === "hola") {
      await sock.sendMessage(from, { text: "Hola! 😄 Soy tu bot." });
    }
  });
}

start();
