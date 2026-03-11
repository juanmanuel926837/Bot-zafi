# 💎 Zafiro AI - Asistente Personal por WhatsApp

Zafiro es un asistente virtual avanzado construido para WhatsApp, operando 24/7 sin depender de la API oficial (gracias a Baileys). Integra múltiples inteligencias artificiales (Gemini 2.5, Llama 3.3, Groq Whisper) para agendar citas, leer imágenes, analizar y crear documentos, gestionar contactos en Google Sheets, subir archivos a Google Drive, reenviar multimedia, y enviar boletines de noticias de forma totalmente automatizada.

Este proyecto está diseñado para funcionar en la capa gratuita (Free Tier) de servicios Cloud como Render, Groq y Google AI Studio.

---

## 🎯 Capacidades Principales (Features)

1. **Agendador de Google Calendar y Meet por Voz y Texto**
   * Transcribe mensajes de audio al instante usando **Groq Whisper**.
   * Analiza la intención del usuario usando **Llama 3.3 70B** para extraer Título, Fecha, Hora y necesidad de videollamada.
   * Crea automáticamente el evento en Google Calendar y si lo pides, incluye enlace de **Google Meet**.
   * **Alertas Activas:** Un *CronJob* escanea tu agenda en silencio cada 15 minutos; si tienes una cita próxima, te alertará automáticamente enviándote un WhatsApp al celular.

2. **Visión IA (Gemini Vision)**
   * Lee cualquier imagen enviada (afiches, invitaciones, fotos).
   * Si la imagen contiene un evento, propone agendarlo.
   * Si no es un evento, entra en modo conversacional recordando la imagen para que puedas pedirle traducciones o resúmenes ("Modo IA").

3. **Análisis de PDFs, Generación de Documentos y Google Drive**
   * Al recibir un PDF o archivo, extrae el texto localmente.
   * Llama a Gemini para encontrar los puntos clave y conclusiones del documento.
   * Te permite elegir entre generar un **PowerPoint (.pptx)**, un **Informe PDF (.pdf)** o subir el archivo original a **Google Drive**.
   * Te envía el nuevo archivo o el enlace a tu nube directamente por WhatsApp.

4. **Radar de Inteligencia Artificial (News Digest)**
   * Escanea feeds RSS de Google News (Inglés y Español) sobre herramientas de inteligencia artificial.
   * Filtra las noticias repetidas y genera un boletín resumen usando Gemini.
   * **Automático:** Se envía a los dueños autorizados a las 10:00 AM, 12:00 PM, 4:00 PM y 6:00 PM (hora de Perú).
   * **Manual:** Se puede solicitar en cualquier momento con el comando `"noticias ia"`.

5. **Modo Experto (ChatBot con Memoria)**
   * Se activa escribiendo `"modo experto"`.
   * Permite conversar con Gemini 2.5 Flash de forma prolongada manteniendo el contexto de toda la charla. 
   * Útil para redactar correos, planear estrategias o consultas complejas.

---

## 🛠️ Arquitectura y Tecnologías

El bot está estructurado en módulos bajo la carpeta `/services` para separar las lógicas de IA y generación de documentos del archivo principal (`index.js`).

### Stack Tecnológico
* **Backend:** Node.js, Express (para mantener el bot vivo con Healthchecks).
* **WhatsApp:** `@whiskeysockets/baileys` (comunicación directa a través de WebSockets).
* **IA Cognitiva & Texto:** `@google/generative-ai` (Gemini 2.5 Flash, Gemini 2.0 Flash) para análisis profundo y generación de noticias.
* **IA Rápida (NLP):** Groq API (`llama-3.3-70b-versatile`) para clasificar eventos y chatear por defecto.
* **IA Audio:** Groq API (`whisper-large-v3`) para transcribir audios .ogg de WhatsApp.
* **Calendario:** `googleapis` (OAuth2).
* **Documentos:** `pptxgenjs` (PowerPoint), `pdfkit` (PDF), `pdf2json` (lectura local).
* **Automatización:** `node-cron` (Jobs programados), `xml2js` (parseo de RSS).

### Sistemas de Robustez Incorporados
* **Gemini Fallback Wrapper:** Si una API Key de Google excede su límite gratuito (Error 429), el bot rota automáticamente a otra llave dentro del archivo `.env` o busca un modelo con menos carga, garantizando siempre una respuesta.
* **Cleanup Garante (Dead Man's Switch):** Todo archivo temporal (.ogg, .jpg, .pdf) generado para ser analizado tiene un temporizador de auto-eliminación de 2 minutos. Si el usuario no responde en ese lapso, el bot purga automáticamente los archivos y reinicia el estado a `NORMAL`, previniendo fugas de memoria en entornos Cloud como Render.
* **Google Sheets Auto-Reparación:** Si el archivo Excel de contactos existe pero las pestañas tienen nombres incorrectos (por ejemplo, `Hoja 1` en vez de `Contactos`), el sistema las detecta y renombra automáticamente antes de operar.
* **NLP con Normalización de Acentos:** Las palabras clave para detectar intenciones (agendar, enviar, reenviar) se normalizan eliminando acentos antes de la comparación, para que `"envíale"` coincida con `"envi"` y `"reunión"` con `"reunion"`.
* **Extracción Inteligente de Nombres de Carpeta:** El regex para extraer nombres de subcarpetas en Drive reconoce y descarta palabras de relleno como `"llamada"`, `"llamado"` — así `"carpeta llamada basura"` se interpreta como subcarpeta `"basura"`, no como `"llamada basura"`.

---

## 📖 Guía de Usuario (Manual de Uso Rápido)

Zafiro está configurado con una lista blanca (`ALLOWED_USERS`). Solo los números de teléfono autorizados en el código pueden darle órdenes, lo que lo hace completamente seguro.

Si envías cualquier mensaje desde tu número, puedes dictar estas órdenes en cualquier momento:

### 1. Gestión de Eventos y Citas
* **Por Voz (Recomendado):** Envía un audio diciendo *"Zafiro, recuérdame una cita con el dentista el viernes a las 4 de la tarde"*.
* **Por Texto:** Escribe directamente *"Agenda una reunión para revisar ventas mañana a las 10am"*. (Palabras clave: "agendar", "cita", "reunión", "evento", "recuerda").

### 2. Uso Estratégico de Fotos o Imágenes
* **Capturas de eventos:** Si te pasan un pantallazo de un Webinar o un Ticket, mándaselo a Zafiro. Él lo leerá y agendará el evento si lo considera necesario.
* **Consultas sobre imágenes:** Manda una foto en otro idioma o de un documento. Zafiro te dirá *"No parece un evento... ¿Qué quieres hacer?"*. A partir de ahí, responde por audio o texto: *"Tradúcemelo"* o *"Dame un resumen"*.

### 3. Procesar y Respaldar Documentos (PDF, PPT, Google Drive)
* Envía un archivo `.pdf` o documento en el formato normal de WhatsApp.
* Zafiro comenzará a analizarlos.
* Tras analizarlo, Zafiro te dará opciones. Responde **"1"** para recibir un PowerPoint basado en el texto, **"2"** o **"3"** para informes PDF, o **"4"** (o escribe "Súbelo al drive") para respaldar ese documento directamente en tu cuenta de **Google Drive** y recibir el enlace público web.

### 4. Consultar el Radar de Inteligencia Artificial
* Durante el día, Zafiro te hablará automáticamente en sus horarios programados con el resumen mundial.
* Si no quieres esperar, envía un texto o audio que diga **"Noticias IA"** o **"Radar IA"**, e inmediatamente ejecutará una nueva búsqueda de las noticias más frescas.

### 5. Base de Datos y Envío de Mensajes (Google Sheets)
Zafiro usa tu carpeta de Drive para auto-generar un archivo Excel maestro llamado **Contactos Zafiro**. En él mantiene el registro de tus aliados y los documentos respaldados.
* **Agregar Contactos:** Envía un mensaje como *"Guarda este contacto: Chaveli con número +51999888777"*. Zafiro extraerá los datos y los dejará en tu hoja "Contactos". (Si no proporcionas código de país, asigna +51 por defecto).
* **Enviar Mensajes:** Pídele a Zafiro que envíe un mensaje a alguien de tu base de datos: *"Escríbele a Chaveli y dile que su documento está listo"*. Zafiro buscará en tu Sheets, armará el destino y despachará texto firmado a su nombre automáticamente.
* **Reenvío de Multimedia (Forwarding):** Manda cualquier Foto, Documento o Nota de Voz a Zafiro. Luego, en los siguientes 2 minutos envíale un comando: *"Pásale este audio a Mark"*. Zafiro enviará el peso completo del multimedia al destino.
* **Auto-registro Drive:** Todo archivo o imagen que pidas subir a Google Drive dejará su link permanentemente registrado en la segunda pestaña *"Archivos Subidos"* de tu Excel.
* **Guardar en Subcarpetas (Drive):** Puedes decirle a Zafiro: *"Guardar en Drive en la carpeta Fotos de Viaje"* o simplemente *"drive llamada Fotos de Viaje"*. Zafiro buscará si existe esa carpeta dentro del directorio raíz, y si no, la creará dinámicamente. El nombre se extrae de forma inteligente descartando palabras como "llamada" o "llamado".
* **Crear Carpeta Vacía:** Únicamente escribe o dicta *"Crea una carpeta llamada Recibos 2025"* y Zafiro la creará inmediatamente dentro de tu carpeta raíz de Drive, devolviendo el enlace directo para abrirla.

### 6. Chat Avanzado y Comandos Especiales
* **Temporizador de Hombre Muerto (Auto-Limpieza):** Por seguridad e integridad del servidor, todo archivo y sesión iniciada tiene un *Dead Man's Switch* de 2 minutos (120 segundos). Si envías una foto o documento y no hablas en ese lapso, el sistema purgará su propia memoria RAM y borrará tu archivo del disco duro para que no existan cuellos de botella ni fugas de datos.
* **Menú Principal Inteligente:** Zafiro entiende lenguaje natural para la autoayuda. Mándale un texto o audio que diga `"ayuda"`, `"comandos"`, `"menú"` o `"qué puedes hacer"` y desplegará un panel interactivo con todas sus funciones vitales.
* **`modo experto`** *(o "activa el modo súper inteligente")*: Congela el agendador y te conecta directamente a Gemini 2.5 Flash con memoria. Te sirve como asistente de investigación, redacción, u opiniones de diseño.
* **`salir del modo`**: Cierra la sesión de Modo Experto y borra la memoria visual transitoria.
* **`estado`**: El bot te devuelve información vital de cómo está funcionando su servidor (tiempo online, mensajes respondidos, estado de las IAs).
* **`!token`** *(o "renovar")*: Genera un link para que puedas re-autorizar tu API de Google en el caso de que tu sesión haya caducado por motivos de seguridad temporal.

---

*Desarrollado y automatizado para operar 24/7 sin servidor físico.*
