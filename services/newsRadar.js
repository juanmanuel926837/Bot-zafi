import axios from 'axios';
import { parseStringPromise } from 'xml2js';
import { GoogleGenerativeAI } from '@google/generative-ai';
import dotenv from 'dotenv';

dotenv.config();

let radarKeyIndex = 0;

function getGeminiClient() {
    const keysStr = process.env.GEMINI_API_KEYS || process.env.GEMINI_API_KEY;
    if (!keysStr) throw new Error('GEMINI_API_KEYS no configurada.');
    const keys = keysStr.split(',').map(k => k.trim()).filter(k => k.length > 0);
    const key = keys[radarKeyIndex % keys.length];
    radarKeyIndex = (radarKeyIndex + 1) % keys.length;
    return new GoogleGenerativeAI(key);
}

// ─── Fuentes RSS de Google News para IA ─────────────────────────────────────
const RSS_FEEDS = [
    // Español: Inteligencia Artificial
    'https://news.google.com/rss/search?q=inteligencia+artificial+nueva+herramienta&hl=es-419&gl=US&ceid=US:es-419',
    // Inglés: New AI tools (captura noticias antes de ser traducidas)
    'https://news.google.com/rss/search?q=new+AI+tool+launch+2025&hl=en-US&gl=US&ceid=US:en',
    // Google AI específico
    'https://news.google.com/rss/search?q=Google+AI+Gemini+NotebookLM+launch&hl=es-419&gl=US&ceid=US:es-419',
];

// ─── Fetch y parseo de un feed RSS ──────────────────────────────────────────
async function fetchFeed(url) {
    try {
        const response = await axios.get(url, {
            timeout: 10000,
            headers: { 'User-Agent': 'Mozilla/5.0 Zafiro-Bot/1.0' }
        });
        const parsed = await parseStringPromise(response.data);
        const items = parsed?.rss?.channel?.[0]?.item || [];

        return items.slice(0, 5).map(item => ({
            title: item.title?.[0] || '',
            link: item.link?.[0] || '',
            pubDate: item.pubDate?.[0] || '',
            source: item.source?.[0]?._ || item.source?.[0] || '',
        }));
    } catch (e) {
        console.error(`⚠️ Error fetching RSS ${url}:`, e.message);
        return [];
    }
}

// ─── Obtener noticias únicas de todas las fuentes ───────────────────────────
async function getAllAINews() {
    const allResults = await Promise.all(RSS_FEEDS.map(fetchFeed));
    const all = allResults.flat();

    // Deduplicar por título (evitar repetidos)
    const seen = new Set();
    return all.filter(item => {
        const key = item.title.toLowerCase().substring(0, 40);
        if (seen.has(key)) return false;
        seen.add(key);
        return item.title.length > 10;
    }).slice(0, 8); // Máximo 8 noticias
}

// ─── Generar resumen elegante con Gemini ────────────────────────────────────
async function summarizeNewsWithGemini(newsItems) {
    const client = getGeminiClient();
    const model = client.getGenerativeModel({ model: 'gemini-1.5-flash' });

    const newsList = newsItems.map((n, i) =>
        `${i + 1}. ${n.title} (${n.source || 'Google News'})`
    ).join('\n');

    const prompt = `Eres Zafiro, un asistente de IA especializado en tecnología. Se te proporcionan titulares de noticias recientes de Inteligencia Artificial.

Tu tarea es:
1. Seleccionar las 5 noticias MÁS RELEVANTES e impactantes sobre herramientas de IA NUEVAS, lanzamientos importantes o avances significativos.
2. Redactar un resumen breve y emocionante de cada una (máximo 2 líneas de contexto por noticia).
3. Usar emojis apropiados al tipo de noticia (🎵 música, 🎨 imagen, 🧠 LLM, 📄 documentos, 🤖 agentes, etc.).
4. Responder en ESPAÑOL siempre, aunque el titular esté en inglés.

Responde SOLO en este formato WhatsApp (sin encabezados markdown, sin backticks):

🔥 *RADAR IA - Nuevas Herramientas* 💎
📅 [Fecha y hora actual en Lima, Perú]

[número]️⃣ [emoji] *[nombre de la herramienta o empresa]*
[1-2 líneas de explicación clara y emocionante]

[Repetir para cada noticia]

─────────────────────
_Zafiro te mantiene al día cada 6 horas_ 🕐

NOTICIAS DISPONIBLES:
${newsList}

FECHA Y HORA ACTUAL (Lima, Perú): ${new Date().toLocaleString('es-PE', { timeZone: 'America/Lima', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;

    const result = await model.generateContent(prompt);
    return result.response.text().trim();
}

// ─── Función principal: obtener y redactar el boletín ───────────────────────
export async function getAINewsDigest() {
    console.log('📡 [Radar IA] Obteniendo últimas noticias...');
    const news = await getAllAINews();

    if (news.length === 0) {
        return '⚠️ *Radar IA:* No se pudieron obtener noticias en este momento. Los feeds de Google News están temporalmente inaccesibles. Reintentando en 6 horas.';
    }

    console.log(`📰 [Radar IA] ${news.length} noticias únicas recopiladas. Resumiendo con Gemini...`);
    const digest = await summarizeNewsWithGemini(news);
    console.log('✅ [Radar IA] Boletín generado exitosamente.');
    return digest;
}
