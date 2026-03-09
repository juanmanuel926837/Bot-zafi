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

        const response = await calendar.events.insert({
            calendarId: process.env.GOOGLE_CALENDAR_ID || 'primary',
            resource: event,
        });

        return response.data.htmlLink;

    } catch (error) {
        console.error('Error creating calendar event:', error.message);
        throw error;
    }
}
