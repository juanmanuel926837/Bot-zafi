import axios from 'axios';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
dotenv.config();

// Voz por defecto (Rachel o puedes cambiar la ID)
const DEFAULT_VOICE_ID = '21m00Tcm4TlvDq8ikWAM'; 

export async function generateAudioFromText(text, voiceId = DEFAULT_VOICE_ID) {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    if (!apiKey) {
        throw new Error('ELEVENLABS_API_KEY no configurada. Añádela a tu archivo .env.');
    }

    try {
        console.log(`🎙️ Generando audio con ElevenLabs...`);
        const response = await axios.post(
            `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
            {
                text: text,
                model_id: "eleven_multilingual_v2", // Modelo que soporta español
                voice_settings: {
                    stability: 0.5,
                    similarity_boost: 0.75
                }
            },
            {
                headers: {
                    'Accept': 'audio/mpeg',
                    'xi-api-key': apiKey,
                    'Content-Type': 'application/json'
                },
                responseType: 'arraybuffer' // Importante para recibir archivos
            }
        );

        const tmpDir = './tmp';
        if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
        
        const fileName = `elevenlabs_${Date.now()}.mp3`;
        const filePath = path.join(tmpDir, fileName);
        
        fs.writeFileSync(filePath, response.data);
        console.log(`✅ Audio de ElevenLabs guardado en: ${filePath}`);
        
        return filePath;

    } catch (error) {
        console.error('❌ Error generando audio con ElevenLabs:', error?.response?.data || error.message);
        throw new Error('Error en ElevenLabs API');
    }
}
