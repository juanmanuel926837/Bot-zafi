import fs from 'fs';
import path from 'path';
import * as googleTTS from 'google-tts-api';

/**
 * Genera un archivo de audio (MP3) a partir de un texto usando Google TTS.
 * Es 100% gratuito y no requiere API keys, funcionando perfecto en Render.
 * 
 * @param {string} text - El texto que el bot debe leer.
 * @returns {string} filePath - La ruta absoluta del archivo temporal generado.
 */
export async function generateAudioFromTextGoogle(text) {
    try {
        console.log('🎙️ Generando audio gratuito con Google TTS...');

        // Crear carpeta temporal si no existe
        const tmpDir = path.resolve('./tmp');
        if (!fs.existsSync(tmpDir)) {
            fs.mkdirSync(tmpDir, { recursive: true });
        }

        const fileName = `zafiro_voz_${Date.now()}.mp3`;
        const filePath = path.join(tmpDir, fileName);

        // Si el texto es corto (menos de 200 caracteres), usar método básico
        if (text.length <= 200) {
            const url = googleTTS.getAudioUrl(text, {
                lang: 'es', // Español
                slow: false,
                host: 'https://translate.google.com',
            });
            
            // Descargar el MP3
            const response = await fetch(url);
            const buffer = await response.arrayBuffer();
            fs.writeFileSync(filePath, Buffer.from(buffer));

        } else {
            // Si el texto es muy largo, google-tts-api lo parte en cachitos y los une
            const base64AudioArray = await googleTTS.getAllAudioBase64(text, {
                lang: 'es',
                slow: false,
                host: 'https://translate.google.com',
                splitPunct: ',.?',
            });
            
            // Unir todos los pedacitos en un solo archivo
            const writeStream = fs.createWriteStream(filePath);
            for (const item of base64AudioArray) {
                const buffer = Buffer.from(item.base64, 'base64');
                writeStream.write(buffer);
            }
            writeStream.end();
            
            // Esperar a que termine de escribirse el archivo
            await new Promise((resolve) => writeStream.on('finish', resolve));
        }

        console.log('✅ Audio de Google TTS generado con éxito en:', filePath);
        return filePath;

    } catch (error) {
        console.error('❌ Error generando audio con Google TTS:', error);
        throw error;
    }
}
