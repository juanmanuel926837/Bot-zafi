import { generatePDFReport } from './services/docgen.js';

const mockAnalysis = {
    title: 'Análisis Financiero Trimestral',
    sections: [
        {
            title: 'Resumen Ejecutivo',
            points: ['Los ingresos aumentaron un 15% respecto al trimestre anterior', 'Se redujeron los costos operativos en un 5%', 'Nuevas oportunidades en el mercado asiático']
        },
        {
            title: 'Métricas Clave',
            points: ['CAC (Costo de Adquisición de Clientes) bajó a $120', 'LTV (Valor del Tiempo de Vida del Cliente) subió a $1500', 'Tasa de retención en 92%']
        }
    ],
    conclusions: [
        'El trimestre fue un éxito rotundo en términos de crecimiento y eficiencia operativa.',
        'Se recomienda incrementar la inversión en marketing para el próximo trimestre aprovechar las nuevas oportunidades.'
    ]
};

async function testPDFGeneration() {
    console.log('Generando reporte PDF...');
    try {
        const result = await generatePDFReport(mockAnalysis);
        console.log('✅ Reporte generado exitosamente:');
        console.log(result);
    } catch (e) {
        console.error('❌ Error generando PDF:', e);
    }
}

testPDFGeneration();
