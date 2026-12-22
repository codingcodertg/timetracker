'use strict';
// Consentimiento de la edición de la Store (Microsoft Store Policies 10.5.1 y 10.5.2): antes de abrir la app se dice qué
// se registra y quién lo ve, y se pide un «sí» expreso; se puede retirar desde el menú Privacidad. Sin «sí», la app no abre.
// Si cambia lo que se registra, se cambia el texto Y se sube VERSION: se vuelve a preguntar.
const fs = require('node:fs');

const VERSION = 1;
const POLITICA = 'https://rtg-hub.vercel.app/privacidad';

const TEXTOS = {
  en: {
    menu: 'Privacy', ver: 'What this app records', politica: 'Privacy policy', retirar: 'Withdraw consent and close',
    titulo: 'What this app records',
    mensaje: 'Your employer uses this app to record your work time. While the clock is running, it records your activity on this computer.',
    detalle: [
      'ONLY while the clock is running (from Start to Stop):',
      '',
      '- One screenshot of your main screen at a random moment in each 10-minute period. It shows whatever is on that screen. A notice appears each time. If there was no keyboard or mouse activity, no screenshot is taken.',
      '- How many keys and clicks you press and whether the mouse moves. Never which keys, and never what you type.',
      '- How long the computer is idle, locked or asleep, whether the screen is changing and, when available, the name of the app in front.',
      '',
      'It is sent with your work hours to your company account. You and your company administrators can see it; it is used for hours, payroll and work review. Screenshots are deleted after 14 days. It is stored by our providers Supabase and Vercel.',
      '',
      'With the clock stopped, none of this is recorded.',
      '',
      'You can withdraw your consent at any time in the Privacy menu. The app then closes and records nothing more. Without consent this app does not open; ask your manager about other ways to record your time.',
    ].join('\n'),
    si: 'I agree', no: 'I do not agree', cerrar: 'Close',
  },
  es: {
    menu: 'Privacidad', ver: 'Qué registra esta app', politica: 'Política de privacidad', retirar: 'Retirar el consentimiento y cerrar',
    titulo: 'Qué registra esta app',
    mensaje: 'Tu empresa usa esta app para registrar tu tiempo de trabajo. Con el reloj en marcha, registra tu actividad en esta computadora.',
    detalle: [
      'SOLO con el reloj en marcha (de Iniciar a Parar):',
      '',
      '- Una captura de tu pantalla principal en un momento al azar de cada periodo de 10 minutos. Sale lo que haya en esa pantalla. Aparece un aviso cada vez. Si no hubo actividad de teclado ni ratón, no se toma.',
      '- Cuántas teclas y clics pulsas y si se mueve el ratón. Nunca qué teclas ni lo que escribes.',
      '- Cuánto tiempo está la computadora inactiva, bloqueada o dormida, si la pantalla cambia y, cuando se puede, el nombre de la app que tienes delante.',
      '',
      'Se envía con tus horas a tu cuenta de la empresa. Lo pueden ver tú y los administradores de tu empresa; se usa para horas, nómina y revisión del trabajo. Las capturas se borran a los 14 días. Lo guardan nuestros proveedores Supabase y Vercel.',
      '',
      'Con el reloj parado no se registra nada de esto.',
      '',
      'Puedes retirar tu consentimiento cuando quieras en el menú Privacidad. La app se cierra y no registra nada más. Sin consentimiento esta app no abre; pregunta a tu gerente por otra forma de registrar tu tiempo.',
    ].join('\n'),
    si: 'Acepto', no: 'No acepto', cerrar: 'Cerrar',
  },
};
const textos = (locale) => (/^es/i.test(String(locale || '')) ? TEXTOS.es : TEXTOS.en);

function hayConsentimiento(archivo) {
  try { return JSON.parse(fs.readFileSync(archivo, 'utf8')).version === VERSION; } catch { return false; }
}
function guardarConsentimiento(archivo, ahora = new Date()) {
  fs.writeFileSync(archivo, JSON.stringify({ version: VERSION, cuando: ahora.toISOString() }));
}
function retirarConsentimiento(archivo) {
  fs.rmSync(archivo, { force: true });
}

/** Pregunta hasta que haya un sí o un no. Leer la política no es contestar; cerrar el cuadro (Esc) es un no. */
async function pedirConsentimiento({ archivo, locale, preguntar, abrirPolitica }) {
  if (hayConsentimiento(archivo)) return true;
  const t = textos(locale);
  for (;;) {
    const { response } = await preguntar({
      type: 'info', noLink: true, title: t.titulo, message: t.mensaje, detail: t.detalle,
      buttons: [t.no, t.politica, t.si], defaultId: 0, cancelId: 0,
    });
    if (response === 1) { abrirPolitica(POLITICA); continue; }
    if (response !== 2) return false;
    guardarConsentimiento(archivo);
    return true;
  }
}

module.exports = { VERSION, POLITICA, textos, hayConsentimiento, guardarConsentimiento, retirarConsentimiento, pedirConsentimiento };
