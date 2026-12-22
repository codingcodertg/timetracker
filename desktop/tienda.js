'use strict';
// Microsoft Store (paquete MSIX). La Store firma y actualiza el paquete, así que dentro de la Store NO se usa
// electron-updater ni se toca el arranque en el registro (lo declara el manifiesto: build/store-extensiones.xml).
const fs = require('node:fs');
const path = require('node:path');

/**
 * ¿Es la edición de la Store? `process.windowsStore` solo es true con identidad de paquete (instalada). La marca
 * `edicion: "store"` la pone electron-builder.store.js: así la carpeta sin empaquetar (dist/win-unpacked) tampoco se
 * comporta como la clásica (no busca actualizaciones ni escribe el arranque en el registro).
 */
function esTienda(proc = process, pkg = leerPkg()) {
  return (!!proc && proc.windowsStore === true) || (!!pkg && pkg.edicion === 'store');
}
function leerPkg() {
  try { return require('./package.json'); } catch { return {}; }
}

/** ¿Es una ejecución de desarrollo? Instalada (clásica o Store) nunca: ahí las variables TT_* de prueba no hacen nada. */
function esDesarrollo({ empaquetada, proc = process, pkg = leerPkg() }) {
  if (!empaquetada) return true;
  return !!pkg && pkg.edicion === 'store' && proc.windowsStore !== true;
}

const PLACEHOLDER = /PEGAR_/;

/**
 * Identidad del paquete: Partner Center -> la app -> Product management -> Product identity.
 * Las variables de entorno mandan sobre store-identidad.json. Ninguno de estos datos es secreto.
 */
function identidadDeTienda(env = {}, archivo = path.join(__dirname, 'store-identidad.json')) {
  let json = {};
  try { json = JSON.parse(fs.readFileSync(archivo, 'utf8')); } catch { /* sin archivo: solo variables */ }
  const id = {
    displayName: env.TT_STORE_DISPLAY_NAME || json.displayName || '',
    identityName: env.TT_STORE_IDENTITY_NAME || json.identityName || '',
    publisher: env.TT_STORE_PUBLISHER || json.publisher || '',
    publisherDisplayName: env.TT_STORE_PUBLISHER_DISPLAY_NAME || json.publisherDisplayName || '',
  };
  const faltan = Object.entries(id).filter(([, v]) => !v || PLACEHOLDER.test(v)).map(([k]) => k);
  if (id.publisher && !id.publisher.startsWith('CN=')) faltan.push('publisher (debe empezar por CN=)');
  return { ...id, faltan };
}

/**
 * La versión del paquete a partir de la de package.json. La Store no admite que la primera parte sea 0 y reserva la
 * cuarta (siempre 0): 0.0.51 -> 1.0.51.0. Se suma uno a la primera parte SIEMPRE, para que el orden se conserve si algún
 * día la app llega a 1.x.
 */
function versionDeTienda(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || ''));
  if (!m) throw new Error('Versión no válida para la Store: ' + version);
  const partes = [Number(m[1]) + 1, Number(m[2]), Number(m[3]), 0];
  if (partes.some((n) => n > 65535)) throw new Error('Versión fuera de rango para la Store: ' + version);
  return partes.join('.');
}

module.exports = { esTienda, esDesarrollo, identidadDeTienda, versionDeTienda };
