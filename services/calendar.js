import { google } from 'googleapis';
import dotenv from 'dotenv';
dotenv.config();

export const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.RENDER_URL
        ? `${process.env.RENDER_URL}/oauth2callback`
        : 'http://localhost:3000/oauth2callback'
);

oauth2Client.setCredentials({
    refresh_token: process.env.GOOGLE_REFRESH_TOKEN
});

const calendar = google.calendar({ version: 'v3', auth: oauth2Client });

export async function createEvent(eventDetails) {
    try {
        console.log('Creating event:', eventDetails);

        const event = {
            summary: eventDetails.summary,
            description: eventDetails.description || 'Created via Telegram Bot',
            start: {
                dateTime: eventDetails.start,
                timeZone: 'America/Lima',
            },
            end: {
                dateTime: eventDetails.end,
                timeZone: 'America/Lima',
            },
        };

        if (eventDetails.requires_meet) {
            event.conferenceData = {
                createRequest: {
                    requestId: `zafiro-meet-${Date.now()}`,
                    conferenceSolutionKey: {
                        type: 'hangoutsMeet'
                    }
                }
            };
        }

        const response = await calendar.events.insert({
            calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
            resource: event,
            conferenceDataVersion: 1, // Necesario para que Google asigne el link de Meet
        });

        // Retornar un string combinado o modificar según necesidad.
        // Aquí vamos a dar formato para devolver el enlace final directamente.
        let finalLink = response.data.htmlLink;
        if (response.data.hangoutLink) {
             finalLink = `${response.data.htmlLink}\n🎥 *Enlace de Meet:* ${response.data.hangoutLink}`;
        }
        
        return finalLink;

    } catch (error) {
        console.error('Error creating calendar event:', error.message);
        throw error;
    }
}

// ─── SISTEMA DE RECORDATORIOS ACTIVOS ───────────────────────────────
// Memoria en RAM para no notificar 2 veces el mismo evento
const notifiedEventIds = new Set();

export async function checkAndNotifyUpcomingEvents() {
    try {
        console.log('⏳ Revisando eventos próximos en Google Calendar...');

        // Calcular la ventana de tiempo (ahora hasta dentro de 1 hora)
        const now = new Date();
        const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);

        const response = await calendar.events.list({
            calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
            timeMin: now.toISOString(),
            timeMax: oneHourLater.toISOString(),
            maxResults: 10,
            singleEvents: true,
            orderBy: 'startTime',
        });

        const events = response.data.items || [];
        const eventsToNotify = [];

        for (const event of events) {
            if (!notifiedEventIds.has(event.id)) {
                // Registrar para no volver a avisar
                notifiedEventIds.add(event.id);
                eventsToNotify.push(event);
            }
        }

        // Limpiar memoria de eventos antiguos ocasionalmente (si el Set crece mucho > 500)
        if (notifiedEventIds.size > 500) {
            notifiedEventIds.clear();
        }

        return eventsToNotify;

    } catch (error) {
        console.error('❌ Error leyendo Google Calendar:', error.message);
        return [];
    }
}
