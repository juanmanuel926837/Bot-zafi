import axios from 'axios';

// ─── Códigos WMO de condición climática ────────────────────────────────────
const WMO_CODES = {
    0:  { desc: 'Cielo despejado',          emoji: '☀️' },
    1:  { desc: 'Mayormente despejado',      emoji: '🌤️' },
    2:  { desc: 'Parcialmente nublado',      emoji: '⛅' },
    3:  { desc: 'Nublado',                   emoji: '☁️' },
    45: { desc: 'Niebla',                    emoji: '🌫️' },
    48: { desc: 'Niebla con escarcha',       emoji: '🌫️' },
    51: { desc: 'Llovizna ligera',           emoji: '🌦️' },
    53: { desc: 'Llovizna moderada',         emoji: '🌦️' },
    55: { desc: 'Llovizna intensa',          emoji: '🌧️' },
    61: { desc: 'Lluvia ligera',             emoji: '🌧️' },
    63: { desc: 'Lluvia moderada',           emoji: '🌧️' },
    65: { desc: 'Lluvia intensa',            emoji: '🌧️' },
    71: { desc: 'Nevada ligera',             emoji: '🌨️' },
    73: { desc: 'Nevada moderada',           emoji: '❄️' },
    75: { desc: 'Nevada intensa',            emoji: '❄️' },
    77: { desc: 'Granizo',                   emoji: '🌨️' },
    80: { desc: 'Chubascos ligeros',         emoji: '🌦️' },
    81: { desc: 'Chubascos moderados',       emoji: '🌧️' },
    82: { desc: 'Chubascos intensos',        emoji: '⛈️' },
    95: { desc: 'Tormenta eléctrica',        emoji: '⛈️' },
    96: { desc: 'Tormenta con granizo',      emoji: '⛈️' },
    99: { desc: 'Tormenta con granizo fuerte', emoji: '⛈️' },
};

function getWMO(code) {
    return WMO_CODES[code] || { desc: 'Condición desconocida', emoji: '🌡️' };
}

/**
 * Busca las coordenadas de una ciudad usando la API de geocodificación de Open-Meteo (gratis, sin API key)
 */
async function geocodeCity(cityName) {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cityName)}&count=1&language=es&format=json`;
    const response = await axios.get(url, { timeout: 8000 });
    if (!response.data.results || response.data.results.length === 0) {
        throw new Error(`No encontré la ciudad "${cityName}". Revisa el nombre e intenta de nuevo.`);
    }
    const result = response.data.results[0];
    return {
        name: result.name,
        country: result.country,
        region: result.admin1 || '',
        lat: result.latitude,
        lon: result.longitude,
        timezone: result.timezone,
    };
}

/**
 * Obtiene el clima actual de una ciudad usando Open-Meteo (100% gratis, sin API key)
 * @param {string} cityName - Nombre de la ciudad en cualquier idioma
 * @returns {string} Mensaje formateado para WhatsApp
 */
export async function getWeatherForCity(cityName) {
    try {
        // 1. Geocodificar la ciudad
        const geo = await geocodeCity(cityName);

        // 2. Obtener clima actual
        const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${geo.lat}&longitude=${geo.lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,windspeed_10m,weathercode,uv_index&timezone=${encodeURIComponent(geo.timezone)}&forecast_days=1`;
        const weatherRes = await axios.get(weatherUrl, { timeout: 8000 });
        const c = weatherRes.data.current;
        const wmo = getWMO(c.weathercode);

        // 3. Formatear la respuesta
        const location = geo.region ? `${geo.name}, ${geo.region}, ${geo.country}` : `${geo.name}, ${geo.country}`;
        const now = new Date().toLocaleString('es-PE', { timeZone: geo.timezone, hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'long' });

        const msg =
            `${wmo.emoji} *Clima en ${location}*\n` +
            `_${now}_\n\n` +
            `${wmo.emoji} *Condición:* ${wmo.desc}\n` +
            `🌡️ *Temperatura:* ${c.temperature_2m}°C\n` +
            `🤔 *Sensación térmica:* ${c.apparent_temperature}°C\n` +
            `💧 *Humedad:* ${c.relative_humidity_2m}%\n` +
            `🌬️ *Viento:* ${c.windspeed_10m} km/h\n` +
            `🌧️ *Precipitación:* ${c.precipitation} mm\n` +
            `☀️ *Índice UV:* ${c.uv_index ?? 'N/D'}\n\n` +
            `_Dato obtenido de Open-Meteo (tiempo real)_`;

        return msg;

    } catch (error) {
        if (error.message.includes('No encontré')) throw error;
        console.error('❌ Error obteniendo clima:', error.message);
        throw new Error('No pude conectar con el servicio meteorológico. Intenta nuevamente en un momento.');
    }
}
