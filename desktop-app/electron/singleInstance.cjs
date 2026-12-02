'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

// Windows named pipes are released by the kernel when the owner exits, even
// after a crash. The scope uses the Windows user's app-data root, not userData,
// so copies with different --user-data-dir values share the same guard.
function pipeName(appData, appId) {
  const scope = `${String(appId)}\0${path.resolve(appData).toLowerCase()}`;
  const suffix = crypto.createHash('sha256').update(scope).digest('hex').slice(0, 24);
  return `\\\\.\\pipe\\bossdot-instance-${suffix}`;
}

function signalExisting(name) {
  return new Promise((resolve) => {
    const socket = net.createConnection(name);
    let done = false;
    const finish = (activated) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(activated);
    };
    socket.setTimeout(1000, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => socket.write('activate'));
    socket.once('data', (data) => finish(String(data) === 'ok'));
    socket.once('end', () => finish(false));
  });
}

async function acquireGlobalInstance({ appData, appId, onActivate }) {
  const name = pipeName(appData, appId);
  const server = net.createServer((socket) => {
    socket.setTimeout(1000, () => socket.destroy());
    socket.once('error', () => {});
    socket.once('data', (data) => {
      if (String(data) !== 'activate') { socket.destroy(); return; }
      socket.end('ok');
      try { onActivate?.(); } catch { /* activation must not crash the owner */ }
    });
  });
  return await new Promise((resolve) => {
    let settled = false;
    server.on('error', async (error) => {
      if (settled) return;
      settled = true;
      if (error.code === 'EADDRINUSE') {
        resolve({ ok: false, reason: 'already-running', activated: await signalExisting(name) });
      } else {
        resolve({ ok: false, reason: 'unavailable', error: error.code || 'UNKNOWN' });
      }
    });
    server.listen(name, () => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, release: () => { try { server.close(); } catch {} } });
    });
  });
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; }
}

// Also write the legacy per-data-directory marker, plus the normal BossDot
// marker, so a previously installed version can notice the new instance.
function acquireLegacyLocks(lockPaths, options = {}) {
  const owner = String(options.pid || process.pid);
  const isAlive = options.isAlive || processIsAlive;
  const now = options.now || Date.now;
  const owned = [];
  const release = () => {
    for (const file of owned.splice(0)) {
      try { if (fs.readFileSync(file, 'utf8').trim() === owner) fs.unlinkSync(file); } catch {}
    }
  };
  const unique = [...new Map(lockPaths.map((item) => [path.resolve(item).toLowerCase(), path.resolve(item)])).values()];
  try {
    for (const file of unique) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      try {
        const stat = fs.statSync(file);
        // An unreadable marker is not evidence that its owner is gone.
        const pid = Number.parseInt(fs.readFileSync(file, 'utf8').trim(), 10) || 0;
        if ((pid > 0 && isAlive(pid)) || (!(pid > 0) && now() - stat.mtimeMs < 30_000)) {
          release();
          return { ok: false, reason: 'already-running', pid: pid || null };
        }
        fs.unlinkSync(file);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      let fd;
      try {
        fd = fs.openSync(file, 'wx', 0o600);
        owned.push(file);
        fs.writeFileSync(fd, owner);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    }
    return {
      ok: true,
      touch: () => {
        for (const file of owned) {
          try {
            if (fs.readFileSync(file, 'utf8').trim() === owner) {
              const time = new Date();
              fs.utimesSync(file, time, time);
            }
          } catch {}
        }
      },
      release,
    };
  } catch (error) {
    release();
    return { ok: false, reason: error.code === 'EEXIST' ? 'already-running' : 'unavailable', error: error.code || 'UNKNOWN' };
  }
}

module.exports = { pipeName, acquireGlobalInstance, acquireLegacyLocks, processIsAlive };
