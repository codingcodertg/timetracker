'use strict';
// Draws update-gate.html ON TOP of the page, in its own view: the page underneath is
// neither reloaded nor closed. 'block' covers the whole window; the notices are a
// small strip at the bottom centre (the corners are used by the page).
const path = require('node:path');

function createGate({ WebContentsView, getWindow }) {
  let view = null, owner = null, state = null, loaded = false;

  function layout() {
    if (!view || !state || !owner || owner.isDestroyed()) return;
    const { width, height } = owner.getContentBounds();
    if (state.mode === 'block') { view.setBounds({ x: 0, y: 0, width, height }); return; }
    const w = Math.min(state.mode === 'manual' ? 620 : 540, width - 16), h = 52;
    view.setBounds({ x: Math.round((width - w) / 2), y: height - h - 12, width: w, height: h });
  }
  const blocking = () => !!state && state.mode === 'block';
  function takeFocus() { if (blocking() && view && owner && !owner.isDestroyed() && owner.isFocused()) view.webContents.focus(); }

  function ensure(win) {
    if (view && owner === win) return;
    owner = win; loaded = false;
    view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'update-gate-preload.js'), contextIsolation: true, nodeIntegration: false } });
    view.setBackgroundColor('#00000000');
    const mine = view;
    view.webContents.on('did-finish-load', () => { if (mine !== view) return; loaded = true; if (state) view.webContents.send('tt:gate', state); });
    view.webContents.loadFile(path.join(__dirname, 'update-gate.html'));
    win.contentView.addChildView(view);
    win.on('resize', layout);
    win.on('focus', takeFocus);
    // The page is covered: no key may reach its Start button.
    win.webContents.on('before-input-event', (e) => { if (blocking()) e.preventDefault(); });
    win.on('closed', () => { if (owner !== win) return; try { mine.webContents.close(); } catch (e) { /* gone with the window */ } view = null; owner = null; state = null; });
  }

  return {
    show(next) {
      const win = getWindow();
      if (!win || win.isDestroyed()) return;
      ensure(win);
      const changed = JSON.stringify(next) !== JSON.stringify(state);
      state = next;
      if (!changed) return;
      layout();
      view.setVisible(true);
      if (loaded) view.webContents.send('tt:gate', state);
      takeFocus();
    },
    hide() {
      if (!state) return;
      const was = blocking();
      state = null;
      if (view) view.setVisible(false);
      if (was && owner && !owner.isDestroyed() && owner.isFocused()) owner.webContents.focus();
    },
    owns(sender) { return !!view && sender === view.webContents; },
  };
}
module.exports = { createGate };
