// The app's own little store.
//
// The window is served from http://127.0.0.1:<port>/, and the port is a free
// one picked at launch — so every launch is a *new origin*, and the
// browser's localStorage goes with the old one. A starred team would be gone
// the next morning, and the remembered volume with it.
//
// So the values live in a file of the app's own, in the shell's data
// directory, and the page talks to it through the preload bridge. Both
// shells register it here: the desktop app and the TV app remember their own
// favourites in their own data directories.

const fs = require('node:fs');
const path = require('node:path');

function storePathFor(userData) {
  return path.join(userData, 'arena-store.json');
}

function readStore(userData) {
  try {
    const raw = fs.readFileSync(storePathFor(userData), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    // No file yet, or it cannot be read - an empty store is a fine start.
    return {};
  }
}

function writeStore(userData, store) {
  const target = storePathFor(userData);
  const temporary = `${target}.tmp`;
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(temporary, target);
  } catch (error) {
    // A store that cannot be written is not worth crashing over: the app
    // keeps working, the setting is just not remembered.
    console.warn('[arena] the settings store could not be written:', error.message);
  }
}

/**
 * The store, on the channel the preload bridge speaks.
 *
 * The values are kept as JSON text: the file stays readable, and the browser's
 * storage keeps working exactly as it did.
 */
function registerStore(ipcMain, { userData }) {
  ipcMain.handle('arena-store-get', (_event, key) => {
    if (typeof key !== 'string' || !key) return null;
    const value = readStore(userData)[key];
    return value === undefined ? null : value;
  });

  ipcMain.handle('arena-store-set', (_event, key, value) => {
    if (typeof key !== 'string' || !key) return false;
    const store = readStore(userData);
    store[key] = value;
    writeStore(userData, store);
    return true;
  });
}

module.exports = { registerStore, readStore, writeStore };