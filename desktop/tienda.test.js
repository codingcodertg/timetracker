'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { UUID } = require('builder-util-runtime');
const { esTienda, esDesarrollo, identidadDeTienda, versionDeTienda } = require('./tienda');
const C = require('./clasica');
const K = require('./consentimiento');
const pkg = require('./package.json');

const fila = (sesion, exe = 'Time Tracker.exe') => `"${exe}","123","Console","${sesion}","1,024 K"\r\n`;
const NADA = 'INFO: No tasks are running which match the specified criteria.\r\n';
// Un Windows de mentira: qué contestan tasklist y reg.
function windows({ clasica = NADA, reg = null, falla = false } = {}) {
  return (cmd, args) => {
    if (/reg\.exe$/i.test(cmd)) return reg ? { ok: true, codigo: 0, texto: reg } : { ok: true, codigo: 1, texto: '' };
    if (falla) return { ok: false, codigo: null, texto: '' };
    return { ok: true, codigo: 0, texto: args.some((a) => a.startsWith('PID eq')) ? fila('1', 'TimeTrackerStore.exe') : clasica };
  };
}
const env = { LOCALAPPDATA: 'C:\\L' };
const nunca = () => false;

test('la versión de la Store no empieza por 0, acaba en 0 y conserva el orden', () => {
  assert.equal(versionDeTienda('0.0.51'), '1.0.51.0');
  assert.equal(versionDeTienda('1.2.3'), '2.2.3.0');
  assert.throws(() => versionDeTienda('0.0.51-beta'));
  assert.match(versionDeTienda(pkg.version), /^[1-9]\d*\.\d+\.\d+\.0$/);
});

test('edición y modo de desarrollo', () => {
  assert.equal(esTienda({}, {}), false);
  assert.equal(esTienda({ windowsStore: true }, {}), true);
  assert.equal(esTienda({}, { edicion: 'store' }), true);
  assert.equal(esDesarrollo({ empaquetada: false, proc: {}, pkg: {} }), true);
  assert.equal(esDesarrollo({ empaquetada: true, proc: {}, pkg: {} }), false, 'clásica instalada');
  assert.equal(esDesarrollo({ empaquetada: true, proc: { windowsStore: true }, pkg: { edicion: 'store' } }), false, 'Store instalada');
});

test('la identidad con PEGAR_ se avisa como pendiente', () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tt-id-')), 'id.json');
  fs.writeFileSync(f, JSON.stringify({ displayName: 'X', identityName: 'PEGAR_A', publisher: 'CN=PEGAR_B', publisherDisplayName: 'Y' }));
  assert.deepEqual(identidadDeTienda({}, f).faltan, ['identityName', 'publisher']);
  assert.deepEqual(identidadDeTienda({ TT_STORE_IDENTITY_NAME: 'A.B', TT_STORE_PUBLISHER: 'CN=1' }, f).faltan, []);
});

test('la clave de la clásica sale de su appId', () => {
  assert.equal(UUID.v5(pkg.build.appId, UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')), C.GUID_CLASICA);
  assert.equal(pkg.build.productName + '.exe', C.EXE_CLASICA);
  assert.equal(pkg.name, 'desktop', 'el nombre decide la carpeta de datos que comparten las dos ediciones');
});

test('sin clásica se abre; corriendo o instalada, no', () => {
  assert.equal(C.estadoClasica({ run: windows(), existe: nunca, env }), 'libre');
  assert.equal(C.estadoClasica({ run: windows({ clasica: fila('1') }), existe: nunca, env }), 'corriendo');
  assert.equal(C.estadoClasica({ run: windows(), existe: (p) => p === 'C:\\L\\Programs\\Time Tracker\\Time Tracker.exe', env }), 'instalada');
  const reg = '    UninstallString    REG_SZ    "D:\\Otra\\Uninstall Time Tracker.exe" /currentuser\r\n';
  assert.equal(C.estadoClasica({ run: windows({ reg }), existe: (p) => p === 'D:\\Otra\\Time Tracker.exe', env }), 'instalada');
  assert.equal(C.estadoClasica({ run: windows({ reg }), existe: nunca, env }), 'libre', 'un resto en el registro no bloquea');
});

test('si no se puede saber, no se abre; la clásica de otro usuario de la PC no cuenta', () => {
  assert.equal(C.estadoClasica({ run: windows({ falla: true }), existe: nunca, env }), 'desconocido');
  assert.equal(C.estadoClasica({ run: windows({ clasica: fila('2') }), existe: nunca, env }), 'libre');
  assert.equal(C.hayClasica(C.filasDeTasklist(fila('2'), C.EXE_CLASICA), null), true, 'sin saber mi sesión, cuenta cualquiera');
});

test('la vigilancia avisa una sola vez cuando aparece la clásica, y aguanta un fallo suelto', async () => {
  const salidas = [[null, NADA], [new Error('x')], [null, fila('1')], [null, fila('1')]];
  let vueltas = 0; let avisos = 0;
  C.vigilarClasica(() => { avisos++; }, { cadaMs: 5, miSesion: '1', listar: (cb) => cb(...salidas[Math.min(vueltas++, 3)]) });
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(avisos, 1);
  assert.equal(vueltas, 3, 'deja de mirar tras avisar');
});

test('consentimiento: sin un sí expreso no se abre, y se puede retirar', async () => {
  const archivo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tt-con-')), 'consentimiento.json');
  const pedir = (respuestas, urls = []) => K.pedirConsentimiento({
    archivo, locale: 'es-MX', abrirPolitica: (u) => urls.push(u), preguntar: async () => ({ response: respuestas.shift() }),
  });
  assert.equal(await pedir([0]), false);
  assert.equal(K.hayConsentimiento(archivo), false);
  const urls = [];
  assert.equal(await pedir([1, 2], urls), true, 'leer la política vuelve a preguntar');
  assert.deepEqual(urls, [K.POLITICA]);
  assert.equal(await pedir([]), true, 'ya no se pregunta');
  K.retirarConsentimiento(archivo);
  assert.equal(K.hayConsentimiento(archivo), false);
  fs.writeFileSync(archivo, JSON.stringify({ version: K.VERSION - 1 }));
  assert.equal(K.hayConsentimiento(archivo), false, 'un texto anterior no vale');
});
