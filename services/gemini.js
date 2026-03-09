import { GoogleGenerativeAI } from "@google/generative-ai";
import fs from "fs";
import dotenv from "dotenv";

dotenv.config();

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

/**
 * Lee la imagen y la convierte a GoogleGenerativeAI.Part object
 */
function fileToGenerativePart(path, mimeType) {
    return {
        inlineData: {
            data: Buffer.from(fs.readFileSync(path)).toString("base64"),
            mimeType
        },
    };
}

/**
 * Recibe una imagen temporal y extrae el texto usando Gemini Vision
 */
export async function analyzeImageWithGemini(imagePath, mimeType = "image/jpeg") {
    try {
        if (!process.env.GEMINI_API_KEY) {
            throw new Error("GEMINI_API_KEY no configurada. Añádela en tu archivo .env");
        }

        // Usamos el modelo rápido y multimodal: gemini-1.5-flash
        const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

        const prompt = `Analiza esta imagen y extrae TODO el texto útil que encuentres referente a citas, eventos, invitaciones o reuniones (lugares, fechas, horas, nombres). 
    Si la imagen es solo un afiche o póster, redáctalo de manera que pueda entenderlo un modelo de Inteligencia artificial encargado de crear un evento de Google Calendar. 
    Si la imagen no tiene información de eventos, resume brevemente qué es.`;

        const imageParts = [
            fileToGenerativePart(imagePath, mimeType)
        ];

        const result = await model.generateContent([prompt, ...imageParts]);
        const response = await result.response;
        const text = response.text();

        return text.trim();
    } catch (error) {
        console.error("❌ Error en Gemini Vision API:", error.message);
        return null;
    }
}
