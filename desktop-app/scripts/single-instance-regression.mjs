import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const modulePath = join(root, 'electron', 'singleInstance.cjs');
const { acquireLegacyLocks } = createRequire(import.meta.url)(modulePath);
const dir = mkdtempSync(join(tmpdir(), 'bossdot-single-instance-'));
const children = [];
const workerSource = `
const path = require('node:path');
const { acquireGlobalInstance, acquireLegacyLocks } = require(process.argv[1]);
const scope = process.argv[2], profile = process.argv[3];
(async () => {
  const global = await acquireGlobalInstance({ appData: scope, appId: 'local.bossdot.test', onActivate: () => process.send?.({ kind: 'activate' }) });
  if (!global.ok) { process.send?.({ kind: 'blocked', reason: global.reason, activated: global.activated }); return; }
  const legacy = acquireLegacyLocks([path.join(scope, 'default', '.lock'), path.join(scope, profile, '.lock')]);
  if (!legacy.ok) { global.release(); process.send?.({ kind: 'blocked', reason: legacy.reason, pid: legacy.pid }); return; }
  process.send?.({ kind: 'owner', pid: process.pid });
  process.on('message', (message) => { if (message === 'release') { legacy.release(); global.release(); process.exit(0); } });
})().catch((error) => { process.send?.({ kind: 'error', message: String(error) }); process.exit(1); });
`;

function launch(profile) {
  const child = spawn(process.execPath, ['-e', workerSource, modulePath, dir, profile], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  children.push(child);
  const events = [];
  child.on('message', (message) => { events.push(message); });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const result = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`worker timed out: ${stderr}`)), 10000);
    child.on('message', (message) => {
      if (!['owner', 'blocked', 'error'].includes(message.kind)) return;
      clearTimeout(timeout);
      if (message.kind === 'error') reject(new Error(message.message)); else resolve(message);
    });
    child.once('error', reject);
    child.once('exit', (code) => { if (code && code !== 0) { clearTimeout(timeout); reject(new Error(stderr || `worker exit ${code}`)); } });
  });
  return { child, result, events };
}

function exited(child) {
  if (child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once('exit', resolve));
}

try {
  if (process.platform !== 'win32') {
    console.log('Windows named-pipe concurrency test skipped on this platform');
  } else {
    const workers = Array.from({ length: 5 }, (_, i) => launch(`profile-${i}`));
    const results = await Promise.all(workers.map((worker) => worker.result));
    const ownerIndex = results.findIndex((result) => result.kind === 'owner');
    assert.equal(results.filter((result) => result.kind === 'owner').length, 1, 'different profile paths must still share one instance');
    assert.equal(results.filter((result) => result.kind === 'blocked' && result.reason === 'already-running').length, 4);
    assert.ok(results.filter((result) => result.kind === 'blocked').every((result) => result.activated === true), 'duplicate launch should signal the running instance');
    const owner = workers[ownerIndex].child;
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(workers[ownerIndex].events.some((event) => event.kind === 'activate'), 'the owner receives a request to show its window');
    const defaultMarker = join(dir, 'default', '.lock');
    assert.equal(readFileSync(defaultMarker, 'utf8'), String(owner.pid));
    owner.send('release');
    await exited(owner);
    await Promise.all(workers.filter((_, i) => i !== ownerIndex).map(({ child }) => exited(child)));

    const next = launch('later-profile');
    assert.equal((await next.result).kind, 'owner', 'instance can start after owner exits');
    next.child.send('release');
    await exited(next.child);

    mkdirSync(dirname(defaultMarker), { recursive: true });
    writeFileSync(defaultMarker, String(process.pid));
    const oldHeartbeat = new Date(Date.now() - 10 * 60 * 1000);
    utimesSync(defaultMarker, oldHeartbeat, oldHeartbeat);
    const legacy = launch('legacy-check');
    const blocked = await legacy.result;
    assert.equal(blocked.reason, 'already-running', 'a live legacy owner blocks even when its heartbeat is old');
    assert.equal(readFileSync(defaultMarker, 'utf8'), String(process.pid), 'blocked instance must not remove another owner marker');
    await exited(legacy.child);
    rmSync(defaultMarker);

    writeFileSync(defaultMarker, '99999999');
    const stale = launch('stale-check');
    assert.equal((await stale.result).kind, 'owner', 'dead legacy marker can be recovered');
    stale.child.send('release');
    await exited(stale.child);

    const crashed = launch('crash-check');
    assert.equal((await crashed.result).kind, 'owner');
    crashed.child.kill();
    await exited(crashed.child);
    const recovered = launch('after-crash');
    assert.equal((await recovered.result).kind, 'owner', 'kernel guard and dead marker recover after a crash');
    recovered.child.send('release');
    await exited(recovered.child);
  }
  const initializing = join(dir, 'starting', '.lock');
  mkdirSync(dirname(initializing), { recursive: true });
  writeFileSync(initializing, '');
  assert.equal(acquireLegacyLocks([initializing]).reason, 'already-running', 'a new empty marker may be an instance still starting');
  const invalidParent = join(dir, 'not-a-directory');
  writeFileSync(invalidParent, 'synthetic');
  const unavailable = acquireLegacyLocks([join(invalidParent, 'lock')]);
  assert.equal(unavailable.ok, false, 'lock-write failures must not allow startup');
  console.log('单实例守卫回归通过');
} finally {
  for (const child of children) if (child.exitCode === null) child.kill();
  rmSync(dir, { recursive: true, force: true });
}
