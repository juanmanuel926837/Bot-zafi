import { google } from 'googleapis';
import dotenv from 'dotenv';
import http from 'http';
import url from 'url';
import fs from 'fs';
import path from 'path';

dotenv.config();

const oauth2Client = new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID,
    process.env.GOOGLE_CLIENT_SECRET,
    'http://localhost:3000/oauth2callback'
);

const SCOPES = [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/spreadsheets'
];

const authorizationUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline', // Crucial for receiving a refresh token
    scope: SCOPES,
    prompt: 'consent' // Force consent to ensure refresh token is returned
});

console.log('Authorize this app by visiting this url:', authorizationUrl);

const server = http.createServer(async (req, res) => {
    if (req.url.startsWith('/oauth2callback')) {
        const q = url.parse(req.url, true).query;
        const { tokens } = await oauth2Client.getToken(q.code);
        oauth2Client.setCredentials(tokens);

        if (tokens.refresh_token) {
            console.log('\n\nSUCCESS! Here is your Refresh Token:\n');
            console.log(tokens.refresh_token);
            console.log('\nCopy this token and paste it into your .env file as GOOGLE_REFRESH_TOKEN\n');

            // Try to append to .env automatically
            try {
                const envPath = path.resolve(process.cwd(), '.env');
                let envContent = fs.readFileSync(envPath, 'utf8');
                // Remove existing line if present
                envContent = envContent.replace(/^GOOGLE_REFRESH_TOKEN=.*$/m, '');
                // Append new token
                fs.appendFileSync(envPath, `\nGOOGLE_REFRESH_TOKEN=${tokens.refresh_token}`);
                console.log('✅ Automatically added GOOGLE_REFRESH_TOKEN to .env file!');
            } catch (err) {
                console.error('Could not automatically update .env, please do it manually.');
            }

            res.end('Authentication successful! You can close this tab and return to the console.');
            server.close(() => {
                process.exit(0);
            });
        } else {
            res.end('No refresh token returned. Did you already authorize this app? You might need to revoke access and try again to get a new refresh token.');
            console.log('No refresh token returned. Revoke access here: https://myaccount.google.com/permissions and try again.');
            server.close();
        }
    }
});

server.listen(3000, () => {
    console.log('Listening on port 3000...');
});
