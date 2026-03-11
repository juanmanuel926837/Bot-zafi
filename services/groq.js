import axios from 'axios';
import FormData from 'form-data';
import fs from 'fs';

// ─── Transcribir audio (acepta ruta de archivo local o URL) ─────────────────
export async function transcribeAudio(audioSource) {
    try {
        const form = new FormData();

        if (fs.existsSync(audioSource)) {
            // Archivo local OGG (desde Baileys)
            console.log('📥 Audio local:', audioSource);
            form.append('file', fs.createReadStream(audioSource), 'audio.ogg');
        } else if (audioSource.startsWith('http')) {
            // URL directa (respaldo)
            console.log('📥 Descargando audio desde:', audioSource);
            const response = await axios.get(audioSource, {
                responseType: 'arraybuffer',
                timeout: 30000,
            });
            const buffer = Buffer.from(response.data);

            // Guardar temporalmente
            const tmpPath = `./tmp/dl_audio_${Date.now()}.ogg`;
            if (!fs.existsSync('./tmp')) fs.mkdirSync('./tmp');
            fs.writeFileSync(tmpPath, buffer);

            form.append('file', fs.createReadStream(tmpPath), 'audio.ogg');
        } else {
            throw new Error('Formato de audio no soportado');
        }

        form.append('model', 'whisper-large-v3-turbo');
        form.append('response_format', 'json');
        form.append('language', 'es');

        console.log('🧠 Enviando a Groq Whisper...');
        const groqResponse = await axios.post(
            'https://api.groq.com/openai/v1/audio/transcriptions',
            form,
            {
                headers: {
                    'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
                    ...form.getHeaders(),
                },
                timeout: 60000,
                maxContentLength: Infinity,
                maxBodyLength: Infinity,
            }
        );

        console.log('✅ Transcripción:', groqResponse.data.text);

        // Destruir el `.ogg` web si fue creado por el Flow HTTP como respaldo (Garbage Collection)
        if (audioSource.startsWith('http')) {
            const tmpCleanupPath = form._streams.find(s => typeof s.path === 'string')?.path;
            if (tmpCleanupPath) {
                try { fs.unlinkSync(tmpCleanupPath); } catch (e) { }
            }
        }

        return groqResponse.data.text;

    } catch (error) {
        console.error('❌ Error transcripción:', error.response?.data || error.message);
        throw error;
    }
}

// ─── Analizar texto con IA para extraer detalles del evento ─────────────────
export async function analyzeText(text) {
    try {
        const now = new Date();
        const peruOffset = 5 * 60 * 60 * 1000;
        const peruTime = new Date(now.getTime() - peruOffset);
        const dateString = peruTime.toISOString().replace('T', ' ').substring(0, 19) + ' (UTC-5 Peru)';

        console.log('🧠 Analizando con LLama 3.3...');

        const response = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'llama-3.3-70b-versatile',
            messages: [
                {
                    role: 'system',
                    content: `Fecha/Hora actual: ${dateString}.
Analiza el mensaje del usuario y determina su intención principal. Devuelve tu respuesta EXACTAMENTE en este formato JSON, eligiendo uno de los 4 escenarios:

Escenario 1: Agendar Evento
Si el usuario quiere crear/agendar una cita/reunión.
{
  "intent": "calendar_event",
  "summary": "Título en español",
  "description": "Texto",
  "start": "fecha ISO8601",
  "end": "fecha ISO8601",
  "requires_meet": false // true solo si pide virtual/meet explícitamente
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
Si el usuario grabó un audio o subió una foto y en ese mismo instante pide "envíale este audio/foto/archivo a [Nombre]".
{
  "intent": "forward_media",
  "contactName": "Nombre de la persona destintaria",
  "attachedMessage": "Contenido del texto extra, si pidió agregarle algún mensaje junto al archivo, sino vacío"
}

Escenario 6: Crear Carpeta en Google Drive
Si el usuario pide crear una carpeta (vacía) en Google Drive.
{
  "intent": "create_folder",
  "folderName": "Nombre exacto de la carpeta a crear"
}

Reglas:
- Fechas relativas (mañana, viernes) a ISO8601. Duración evento: 1 hora.
- Número de teléfono: déjalo exactamente como lo dictan (ej: +51...).
- Responde SOLO con JSON válido.`
                },
                { role: 'user', content: text }
            ],
            response_format: { type: 'json_object' },
        }, {
            headers: {
                'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
                'Content-Type': 'application/json',
            },
            timeout: 30000,
        });

        let content = response.data.choices[0].message.content;
        content = content.replace(/```json/g, '').replace(/```/g, '').trim();

        const parsed = JSON.parse(content);
        console.log('✅ Evento:', parsed);
        return parsed;

    } catch (error) {
        const errorMsg = error.response ? JSON.stringify(error.response.data) : error.message;
        console.error('❌ IA falló:', errorMsg);

        return {
            is_event: false,
            summary: text,
            description: text,
            start: new Date().toISOString(),
            end: new Date(Date.now() + 3600000).toISOString(),
            error: errorMsg,
        };
    }
}

// ─── Chatear con IA ───────────────────────────────────────────────────────
export async function chatWithAI(message, customSystemPrompt = null) {
    try {
        console.log('🧠 Respondiendo chat...');

        const sysPrompt = customSystemPrompt || 'Eres Zafiro, un asistente personal por WhatsApp experto y amable. Responde de forma amigable, clara, conversacional y muy directa.';

        const response = await axios.post('https://api.groq.com/openai/v1/chat/completions', {
            model: 'llama-3.3-70b-versatile',
            messages: [
                { role: 'system', content: sysPrompt },
                { role: 'user', content: message }
            ]
        }, {
            headers: {
                'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
                'Content-Type': 'application/json',
            },
            timeout: 30000,
        });

        return response.data.choices[0].message.content;

    } catch (error) {
        console.error('❌ Error chat IA:', error.response?.data || error.message);
        return '⚠️ No pude procesar tu mensaje. Intenta de nuevo.';
    }
}
