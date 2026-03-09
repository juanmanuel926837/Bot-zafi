import axios from 'axios';
import FormData from 'form-data';
import fs from 'fs';
import { exec } from 'child_process';
import util from 'util';

const execPromise = util.promisify(exec);

// ─── Transcribir audio (acepta ruta de archivo local o URL) ─────────────────
export async function transcribeAudio(audioSource) {
    try {
        const form = new FormData();

        let processedAudioPath = audioSource;

        if (fs.existsSync(audioSource)) {
            // Archivo local OGG (desde Baileys)
            console.log('📥 Audio local:', audioSource);

            // CONVERSIÓN FORZOSA a MP3 para Groq usando FFMPEG
            console.log('🔄 Convirtiendo audio de PTT Ogg a MP3 limpio...');
            processedAudioPath = audioSource.replace('.ogg', '.mp3');
            try {
                await execPromise(`ffmpeg -y -i "${audioSource}" -acodec libmp3lame -ab 128k "${processedAudioPath}"`);
                console.log('✅ Audio convertido exitosamente a MP3');
            } catch (ffmpegErr) {
                console.error('❌ Error convirtiendo con FFmpeg:', ffmpegErr);
                // Si ffmpeg falla por alguna razón (ej. local no instalado), enviamos el OGG como respaldo.
                processedAudioPath = audioSource;
            }

            form.append('file', fs.createReadStream(processedAudioPath), 'audio.mp3');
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

            // CONVERSIÓN FORZOSA a MP3
            console.log('🔄 Convirtiendo audio http de PTT Ogg a MP3 limpio...');
            processedAudioPath = tmpPath.replace('.ogg', '.mp3');
            try {
                await execPromise(`ffmpeg -y -i "${tmpPath}" -acodec libmp3lame -ab 128k "${processedAudioPath}"`);
                console.log('✅ Audio convertido exitosamente a MP3');
            } catch (ffmpegErr) {
                console.error('❌ Error convirtiendo http webm/ogg con FFmpeg:', ffmpegErr);
                processedAudioPath = tmpPath;
            }

            form.append('file', fs.createReadStream(processedAudioPath), 'audio.mp3');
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

        // 🧹 Limpiamos ABSOLUTAMENTE TODO el rastro local o temporal que dejamos en disco
        if (processedAudioPath !== audioSource) {
            try { fs.unlinkSync(processedAudioPath); } catch (e) { }
        }

        // Destruir el `.ogg` web si fue creado por el Flow HTTP
        if (audioSource.startsWith('http')) {
            const originalTmp = processedAudioPath.replace('.mp3', '.ogg');
            try { fs.unlinkSync(originalTmp); } catch (e) { }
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
Analiza el mensaje del usuario y determina si su intención principal es AGENDAR, programar, crear o organizar un evento/cita/reunión.
Si el usuario NO está pidiendo agendar una cita (ej. solo está saludando o haciendo una pregunta), responde EXACTAMENTE con este JSON:
{
  "is_event": false
}

Si su intención SÍ es agendar un evento, extrae los detalles y responde con este JSON:
{
  "is_event": true,
  "summary": "Título corto en español",
  "description": "Texto original",
  "start": "fecha ISO8601",
  "end": "fecha ISO8601"
}
- Convierte fechas relativas (mañana, el viernes, etc.) a ISO8601.
- Duración predeterminada: 1 hora.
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
