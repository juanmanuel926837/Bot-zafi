import axios from 'axios';
import FormData from 'form-data';
import fs from 'fs';

const API_BASE = process.env.NLM_API_BASE || 'http://localhost:3000/api';

/**
 * 1. Crea un cuaderno.
 */
export async function createNotebook(title) {
    try {
        const res = await axios.post(`${API_BASE}/notebooks`, { title });
        return { success: true, notebook_id: res.data.notebook_id };
    } catch (error) {
        console.error('[NLM API Error]', error.message);
        return { success: false, error: error.message };
    }
}

/**
 * 2. Sube un documento fuente (PDF, TXT, etc.) a un cuaderno específico.
 */
export async function addSourceFile(notebookId, filePath, fileName) {
    try {
        const formData = new FormData();
        formData.append('file', fs.createReadStream(filePath), { filename: fileName });

        const res = await axios.post(`${API_BASE}/notebooks/${notebookId}/sources/upload`, formData, {
            headers: formData.getHeaders(),
            maxBodyLength: Infinity,
        });

        // NotebookLM API from simple REST might not return data object directly
        return { success: true, data: res.data };
    } catch (error) {
        console.error('[NLM API Error]', error.message);
        return { success: false, error: error.message };
    }
}

/**
 * 3. Solicita la generación de un artefacto (infographic, report, audio).
 */
export async function generateStudioArtifact(notebookId, artifactType) {
    try {
        const res = await axios.post(`${API_BASE}/notebooks/${notebookId}/studio`, { artifact_type: artifactType });
        return { success: true, data: res.data };
    } catch (error) {
        console.error('[NLM API Error]', error.message);
        return { success: false, error: error.message };
    }
}

/**
 * 4. Descarga el artefacto final generado (MP3, PNG/JPG, MD/PDF) en buffer.
 */
export async function downloadArtifact(notebookId, artifactType) {
    try {
        const res = await axios.get(`${API_BASE}/notebooks/${notebookId}/download/${artifactType}`, {
            responseType: 'arraybuffer', // Para recibir archivos binarios
            timeout: 300 * 1000,
        });

        const contentType = res.headers['content-type'];
        const contentDisposition = res.headers['content-disposition'] || '';

        let filename = `notebook_${artifactType}`;
        if (contentDisposition.includes('filename=')) {
            filename = contentDisposition.split('filename=')[1].replace(/"/g, '');
        } else {
            const ext = artifactType === 'audio' ? 'm4a' : artifactType === 'infographic' ? 'png' : 'md';
            filename += `.${ext}`;
        }

        return {
            success: true,
            buffer: Buffer.from(res.data, 'binary'),
            filename,
            contentType
        };
    } catch (error) {
        console.error('[NLM API Error]', error.message);
        return { success: false, error: error.message };
    }
}
