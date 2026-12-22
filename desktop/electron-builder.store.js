// Paquete para la Microsoft Store: `npm run dist:store` -> dist-store/TimeTracker-Store-<versión>.msix
// Parte de la configuración de package.json (la del instalador clásico, que no cambia). El paquete NO se firma aquí:
// lo firma Partner Center al publicarlo. No lleva publish: no hay app-update.yml ni nada que subir.
const fs = require('node:fs');
const { identidadDeTienda, versionDeTienda } = require('./tienda.js');
const pkg = require('./package.json');
const base = pkg.build;

const id = identidadDeTienda(process.env);
if (id.faltan.length) {
  console.warn(`[store] Faltan datos de Partner Center (${id.faltan.join(', ')}). El paquete sirve para probar; la Store lo rechazará. Ver README.md, «Microsoft Store».`);
}
const ok = (v, def) => (v && !/PEGAR_/.test(v) ? v : def); // con placeholders, valores válidos de forma
const nombre = ok(id.displayName, 'Time Tracker (prueba)');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** electron-builder 24 no deja elegir MinVersion ni la versión del manifiesto: se ponen aquí, y si algo no está, falla. */
function ajustaManifiesto(archivo) {
  let m = fs.readFileSync(archivo, 'utf8');
  const cambia = (de, a) => {
    if (!de.test(m)) throw new Error('[store] El manifiesto no tiene lo esperado: ' + de);
    m = m.replace(de, () => a);
  };
  // Partner Center no acepta un .msix que admita Windows 10.0.17134 o anterior.
  cambia(/MinVersion="[^"]*"/, 'MinVersion="10.0.17763.0"');
  cambia(/MaxVersionTested="[^"]*"/, 'MaxVersionTested="10.0.26100.0"');
  cambia(/(?<=\s)Version="[^"]*"/, `Version="${versionDeTienda(pkg.version)}"`);
  cambia(/__NOMBRE__/, xml(nombre));
  fs.writeFileSync(archivo, m);
}

module.exports = {
  ...base,
  publish: null,
  directories: { output: 'dist-store' },
  files: [
    ...base.files,
    '!**/electron-updater/**', // actualiza la Store
    '!node_modules/uiohook-napi/prebuilds/{darwin,linux}-*/**', '!node_modules/uiohook-napi/prebuilds/win32-arm64/**',
    '!node_modules/get-windows/lib/binding/*darwin*/**', '!node_modules/get-windows/main',
  ],
  // Suelto en el paquete: dentro del asar, Electron tendría que copiarlo a la carpeta temporal para cargarlo.
  asarUnpack: ['node_modules/uiohook-napi/prebuilds/**'],
  extraMetadata: { edicion: 'store' },
  // Otro nombre de .exe: así se distingue de la clásica en la lista de procesos (clasica.js).
  win: { ...base.win, target: [{ target: 'appx', arch: ['x64'] }], executableName: 'TimeTrackerStore' },
  appxManifestCreated: ajustaManifiesto,
  appx: {
    artifactName: 'TimeTracker-Store-${version}.msix',
    applicationId: 'TimeTracker',
    identityName: ok(id.identityName, 'RTG.TimeTracker.Placeholder'),
    publisher: ok(id.publisher, 'CN=00000000-0000-0000-0000-000000000000'),
    publisherDisplayName: ok(id.publisherDisplayName, 'RTG Placeholder'),
    displayName: nombre,
    backgroundColor: '#0f1420',
    languages: ['en-US', 'es-MX'],
    // La tarea de inicio va aquí y no con addAutoLaunchExtension, que le pone de TaskId «SlackStartup».
    customExtensionsPath: 'build/store-extensiones.xml',
  },
};
