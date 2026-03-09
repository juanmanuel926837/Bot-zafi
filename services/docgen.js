import PptxGenJS from 'pptxgenjs';
import puppeteer from 'puppeteer';
import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';

// ─── Colores Profesionales ────────────────────────────────────────────
const COLORS = {
    primary: '1a237e',    // Azul oscuro
    accent: '0d47a1',     // Azul medio
    highlight: '42a5f5',  // Azul claro
    dark: '212121',       // Gris oscuro
    light: 'f5f5f5',      // Gris claro
    white: 'FFFFFF',
};

// ═══════════════════════════════════════════════════════════════════════════
// ║                  GENERADOR DE POWERPOINT                              ║
// ═══════════════════════════════════════════════════════════════════════════
export async function generatePPT(analysis) {
    const pptx = new PptxGenJS();
    pptx.author = 'Zafiro AI';
    pptx.company = 'Zafiro Bot';
    pptx.layout = 'LAYOUT_WIDE';

    // ─── SLIDE 1: Portada ─────────────────────────────────────────────
    const slide1 = pptx.addSlide();
    slide1.background = { color: COLORS.primary };

    slide1.addText('💎 ZAFIRO AI', {
        x: 0.5, y: 0.3, w: '90%', h: 0.6,
        fontSize: 14, color: COLORS.highlight, fontFace: 'Arial',
        align: 'left', bold: true
    });

    slide1.addText(analysis.title || 'Análisis de Documento', {
        x: 0.5, y: 1.8, w: '90%', h: 1.5,
        fontSize: 36, color: COLORS.white, fontFace: 'Arial',
        align: 'left', bold: true, wrap: true
    });

    slide1.addText('Generado automáticamente por Zafiro AI', {
        x: 0.5, y: 4.5, w: '90%', h: 0.5,
        fontSize: 12, color: COLORS.highlight, fontFace: 'Arial',
        align: 'left', italic: true
    });

    // ─── SLIDES DE CONTENIDO ──────────────────────────────────────────
    const sections = analysis.sections || [];
    for (const section of sections) {
        const slide = pptx.addSlide();
        slide.background = { color: COLORS.white };

        // Barra superior de color
        slide.addShape(pptx.ShapeType.rect, {
            x: 0, y: 0, w: '100%', h: 0.08, fill: { color: COLORS.primary }
        });

        // Título de sección
        slide.addText(section.title || 'Sección', {
            x: 0.5, y: 0.3, w: '90%', h: 0.8,
            fontSize: 24, color: COLORS.primary, fontFace: 'Arial',
            bold: true, wrap: true
        });

        // Puntos/contenido
        const points = section.points || [section.content || ''];
        const bulletItems = points.map(p => ({
            text: p,
            options: { fontSize: 14, color: COLORS.dark, bullet: { code: '25CF', color: COLORS.accent }, paraSpaceAfter: 8 }
        }));

        slide.addText(bulletItems, {
            x: 0.5, y: 1.3, w: '90%', h: 3.8,
            fontFace: 'Arial', valign: 'top', wrap: true, lineSpacingMultiple: 1.2
        });
    }

    // ─── SLIDE FINAL: Conclusiones ────────────────────────────────────
    if (analysis.conclusions) {
        const slideFinal = pptx.addSlide();
        slideFinal.background = { color: COLORS.primary };

        slideFinal.addText('📌 Conclusiones', {
            x: 0.5, y: 0.5, w: '90%', h: 0.8,
            fontSize: 28, color: COLORS.white, fontFace: 'Arial', bold: true
        });

        const concPoints = Array.isArray(analysis.conclusions) ? analysis.conclusions : [analysis.conclusions];
        const concItems = concPoints.map(c => ({
            text: c,
            options: { fontSize: 16, color: COLORS.light, bullet: { code: '25B6', color: COLORS.highlight }, paraSpaceAfter: 10 }
        }));

        slideFinal.addText(concItems, {
            x: 0.5, y: 1.5, w: '90%', h: 3.5,
            fontFace: 'Arial', valign: 'top', wrap: true, lineSpacingMultiple: 1.3
        });
    }

    // ─── Guardar archivo ──────────────────────────────────────────────
    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    const fileName = `Zafiro_Presentacion_${Date.now()}.pptx`;
    const filePath = path.join(tmpDir, fileName);

    await pptx.writeFile({ fileName: filePath });
    return { filePath, fileName };
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                  GENERADOR DE PDF (BÁSICO)                            ║
// ═══════════════════════════════════════════════════════════════════════════
export async function generatePDFReport(analysis) {
    return new Promise((resolve, reject) => {
        const tmpDir = './tmp';
        if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
        const fileName = `Zafiro_Informe_Basico_${Date.now()}.pdf`;
        const filePath = path.join(tmpDir, fileName);

        const doc = new PDFDocument({
            size: 'A4',
            margin: 50,
            info: {
                Title: analysis.title || 'Informe Zafiro',
                Author: 'Zafiro AI',
            }
        });

        const stream = fs.createWriteStream(filePath);
        doc.pipe(stream);

        // ─── PORTADA ────────────────────────────────────────────────────
        doc.rect(0, 0, doc.page.width, doc.page.height).fill('#1a237e');

        doc.fontSize(14).fillColor('#42a5f5').text('💎 ZAFIRO AI', 50, 50);
        doc.fontSize(32).fillColor('#FFFFFF').text(analysis.title || 'Análisis de Documento', 50, 200, { width: 500 });
        doc.fontSize(12).fillColor('#42a5f5').text('Generado automáticamente por Zafiro AI', 50, 700, { width: 500 });

        // ─── PÁGINAS DE CONTENIDO ───────────────────────────────────────
        const sections = analysis.sections || [];
        for (const section of sections) {
            doc.addPage();
            doc.rect(0, 0, doc.page.width, 6).fill('#1a237e');

            doc.fontSize(22).fillColor('#1a237e').text(section.title || 'Sección', 50, 40, { width: 500 });
            doc.moveTo(50, 70).lineTo(545, 70).strokeColor('#42a5f5').lineWidth(2).stroke();

            doc.moveDown(0.5);
            const points = section.points || [section.content || ''];
            for (const point of points) {
                doc.fontSize(12).fillColor('#212121').text(`•  ${point}`, 60, doc.y, { width: 475, lineGap: 4 });
                doc.moveDown(0.5);
            }
        }

        // ─── CONCLUSIONES ───────────────────────────────────────────────
        if (analysis.conclusions) {
            doc.addPage();
            doc.rect(0, 0, doc.page.width, doc.page.height).fill('#1a237e');

            doc.fontSize(24).fillColor('#FFFFFF').text('📌 Conclusiones', 50, 50, { width: 500 });
            doc.moveDown();

            const concPoints = Array.isArray(analysis.conclusions) ? analysis.conclusions : [analysis.conclusions];
            for (const c of concPoints) {
                doc.fontSize(14).fillColor('#e3f2fd').text(`▶  ${c}`, 60, doc.y, { width: 475, lineGap: 5 });
                doc.moveDown(0.8);
            }
        }

        doc.end();
        stream.on('finish', () => resolve({ filePath, fileName }));
        stream.on('error', reject);
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// ║                  GENERADOR DE HTML Y PDF PROFESIONAL (PUPPETEER)        ║
// ═══════════════════════════════════════════════════════════════════════════
export async function generateProfessionalPDFReport(htmlContent) {
    const tmpDir = './tmp';
    if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);
    const fileName = `Zafiro_Informe_Profesional_${Date.now()}.pdf`;
    const filePath = path.join(tmpDir, fileName);

    // Configurar path y argumentos para Entornos de Producción (ej. Render dockerized) como también Local
    const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || null;
    let browserOptions = {
        headless: "new",
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu'
        ]
    };

    if (executablePath) {
        browserOptions.executablePath = executablePath;
    }

    let browser;
    try {
        browser = await puppeteer.launch(browserOptions);
        const page = await browser.newPage();

        // Cargar HTML
        await page.setContent(htmlContent, { waitUntil: 'networkidle0' });

        // Exportar a PDF
        await page.pdf({
            path: filePath,
            format: 'A4',
            printBackground: true,
            margin: { top: '0', right: '0', bottom: '0', left: '0' }
        });

        return { filePath, fileName };
    } catch (error) {
        console.error("Puppeteer PDF generation error:", error);
        throw error;
    } finally {
        if (browser) {
            await browser.close();
        }
    }
}
