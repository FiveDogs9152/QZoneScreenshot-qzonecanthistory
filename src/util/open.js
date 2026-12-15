'use strict';
const { spawn } = require('child_process');

function launch(command, args, options) {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', ...(options || {}) });
  if (child && typeof child.on === 'function') child.on('error', () => {});
  if (child && typeof child.unref === 'function') child.unref();
  return child;
}

function openPath(target) {
  if (process.platform === 'win32') return launch('explorer.exe', [target]);
  if (process.platform === 'darwin') return launch('open', [target]);
  return launch('xdg-open', [target]);
}

function openUrl(url) {
  if (process.platform === 'win32') return launch('cmd', ['/c', 'start', '', url], { windowsHide: true });
  return openPath(url);
}

module.exports = { openPath, openUrl };
