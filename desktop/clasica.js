'use strict';
// La edición de la Store y la clásica (instalador .exe) NO pueden correr a la vez en la misma PC: las dos se identifican
// ante la web como "desktop" y las dos conducirían la misma sesión. La base no deja solapar horas (082/092), pero al
// pulsar Stop en una, la otra vería la fila cerrada y abriría otra: el reloj seguiría después del Stop.
//
// La clásica ya instalada (0.0.51) no tiene candado de instancia, así que quien se aparta es siempre la Store:
//  - no abre si la clásica está instalada o corriendo;
//  - si la clásica aparece mientras la Store está abierta, la Store se cierra sola (vigilarClasica).
// Sin Electron, para probarlo con node --test.
const { spawnSync, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const EXE_CLASICA = 'Time Tracker.exe';
// Clave de desinstalación de la clásica: UUID v5 de su appId (net.rdztilegroup.timetracker), como lo calcula
// electron-builder. No cambia mientras no cambie el appId (hay una prueba).
const GUID_CLASICA = '464f954b-d448-5661-8672-38bce4779cdb';
const DESINSTALAR = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\' + GUID_CLASICA;
const ARGS_LISTA = ['/FO', 'CSV', '/NH', '/FI', 'IMAGENAME eq ' + EXE_CLASICA];

/** Filas {pid, sesion} de una salida de tasklist /FO CSV /NH. El aviso «no hay tareas» no es CSV y no cuenta. */
function filasDeTasklist(texto, exe) {
  const filas = [];
  for (const linea of String(texto || '').split(/\r?\n/)) {
    const c = [...linea.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    if (c.length >= 4 && (!exe || c[0].toLowerCase() === exe.toLowerCase())) filas.push({ pid: Number(c[1]), sesion: c[3] });
  }
  return filas;
}

/** ¿Hay una clásica en MI sesión de Windows? Otro usuario de la misma PC es otra persona: no cuenta. */
function hayClasica(filas, miSesion) {
  return filas.some((f) => miSesion == null || f.sesion === miSesion);
}

function correr(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout: 8000 });
  return { ok: !r.error && r.status !== null, codigo: r.status, texto: r.stdout || '' };
}
// Ruta completa: en Windows, un nombre a secas se busca también en la carpeta de trabajo.
const sys32 = (exe) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', exe);

function miSesionDeWindows(run = correr) {
  const r = run(sys32('tasklist.exe'), ['/FO', 'CSV', '/NH', '/FI', 'PID eq ' + process.pid]);
  return (r.ok && r.codigo === 0 && filasDeTasklist(r.texto)[0]?.sesion) || null;
}

/** Carpeta de instalación que apunta el desinstalador: "C:\\...\\Uninstall Time Tracker.exe" /currentuser */
function carpetaDelDesinstalador(textoReg) {
  const m = /UninstallString\s+REG_\w+\s+"([^"]+)"/i.exec(String(textoReg || ''));
  return m ? path.win32.dirname(m[1]) : null;
}

/** ¿Está instalada? La clave Y el .exe: un resto en el registro no puede dejar a nadie fuera. */
function clasicaInstalada({ run = correr, existe = fs.existsSync, env = process.env } = {}) {
  const carpetas = env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, 'Programs', 'Time Tracker')] : [];
  for (const raiz of ['HKCU', 'HKLM']) {
    const r = run(sys32('reg.exe'), ['query', raiz + '\\' + DESINSTALAR, '/v', 'UninstallString']);
    const c = r.ok && r.codigo === 0 ? carpetaDelDesinstalador(r.texto) : null;
    if (c) carpetas.push(c);
  }
  return carpetas.some((c) => existe(path.win32.join(c, EXE_CLASICA)));
}

/**
 * 'corriendo' | 'instalada' | 'desconocido' | 'libre'. Solo 'libre' deja abrir. Si no se puede ver la lista de procesos
 * no se abre: estas horas van a la nómina.
 */
function estadoClasica(o = {}) {
  const run = o.run || correr;
  const r = run(sys32('tasklist.exe'), ARGS_LISTA);
  if (!r.ok || r.codigo !== 0) return 'desconocido';
  if (hayClasica(filasDeTasklist(r.texto, EXE_CLASICA), miSesionDeWindows(run))) return 'corriendo';
  return clasicaInstalada({ ...o, run }) ? 'instalada' : 'libre';
}

/** Mira cada `cadaMs` si apareció la clásica y avisa una sola vez. Devuelve cómo dejar de mirar. */
function vigilarClasica(alAparecer, { cadaMs = 5000, miSesion = miSesionDeWindows(), listar = listarAsync } = {}) {
  let parado = false;
  let ocupado = false;
  const timer = setInterval(() => {
    if (ocupado || parado) return;
    ocupado = true;
    listar((err, texto) => {
      ocupado = false;
      if (parado || err) return; // un fallo suelto se vuelve a mirar en la vuelta siguiente
      if (hayClasica(filasDeTasklist(texto, EXE_CLASICA), miSesion)) { parado = true; clearInterval(timer); alAparecer(); }
    });
  }, cadaMs);
  return () => { parado = true; clearInterval(timer); };
}
function listarAsync(cb) {
  execFile(sys32('tasklist.exe'), ARGS_LISTA, { windowsHide: true, timeout: 8000 }, (e, out) => cb(e, out));
}

module.exports = {
  EXE_CLASICA, GUID_CLASICA, filasDeTasklist, hayClasica, carpetaDelDesinstalador, clasicaInstalada, estadoClasica,
  vigilarClasica, miSesionDeWindows,
};
