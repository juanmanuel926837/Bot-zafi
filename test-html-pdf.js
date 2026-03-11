import { generateProfessionalPDFReport } from './services/docgen.js';

async function testHTMLToPDF() {
    console.log('Generando reporte PDF Profesional...');
    try {
        const html = `<!DOCTYPE html><html><head><title>Test</title></head><body><h1>Hola Mundo</h1></body></html>`;
        const result = await generateProfessionalPDFReport(html);
        console.log('✅ Reporte generado exitosamente:');
        console.log(result);
    } catch (e) {
        console.error('❌ Error generando PDF:', e);
    }
}

testHTMLToPDF();
