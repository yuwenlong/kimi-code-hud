// Loaded with --import into the caged logic process before any logic code runs.
// --permission bounds filesystem writes, child processes, and network; this fence closes
// module imports and global escape hatches.

import { Console } from 'node:console';
import diagnostics from 'node:diagnostics_channel';
import fs from 'node:fs';
import { registerHooks } from 'node:module';

const table = (entries) => Object.freeze(Object.assign(Object.create(null), entries));
const ALLOWED = table({
  'node:fs': 1,
  'node:path': 1,
  'node:url': 1,
  'node:crypto': 1,
});
const ROOT = new URL('./src/', import.meta.url).href;
const Err = Error;
const slice = Function.prototype.call.bind(String.prototype.slice);
const startsWith = (s, prefix) => typeof s === 'string' && s.length >= prefix.length && slice(s, 0, prefix.length) === prefix;
const allowedBuiltin = (id) => ALLOWED[startsWith(id, 'node:') ? id : `node:${id}`] === 1;
const { readFileSync, writeSync } = fs;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (startsWith(resolved.url, 'node:') ? !allowedBuiltin(resolved.url) : !startsWith(resolved.url, ROOT)) {
      throw new Err(`fence: ${resolved.url} is not allowed`);
    }
    return resolved;
  },
});

if (process.execArgv.includes('--permission-audit')) {
  const outside = new Set();
  for (const scope of ['fs', 'net', 'child', 'worker', 'inspector', 'wasi', 'addon']) {
    diagnostics.subscribe(`node:permission-model:${scope}`, (m) => outside.add(`${m.permission} ${m.resource ?? ''}`.trim()));
  }
  process.on('exit', () => writeSync(2, `kimi-code-hud audit ${JSON.stringify([...outside])}\n`));
}

const seal = (object, key, value) => {
  try { delete object[key]; } catch {}
  Object.defineProperty(object, key, { value, writable: false, configurable: false, enumerable: false });
};

const getBuiltinModule = process.getBuiltinModule;
if (typeof getBuiltinModule === 'function') {
  seal(process, 'getBuiltinModule', (id) => {
    if (!allowedBuiltin(id)) throw new Err(`fence: ${id} is not allowed`);
    return getBuiltinModule(id);
  });
}
for (const key of ['fetch', 'WebSocket', 'EventSource', 'Navigator', 'navigator']) seal(globalThis, key, undefined);
for (const key of [
  'binding', '_linkedBinding', 'dlopen', 'kill', '_kill', '_debugProcess', 'execve', 'setuid', 'setgid', 'seteuid',
  'setegid', 'initgroups', 'setgroups', 'chdir', 'loadEnvFile', 'openStdin', 'channel',
]) seal(process, key, undefined);

const writer = (fd) => Object.freeze({
  write(chunk) {
    try { writeSync(fd, String(chunk)); } catch {}
    return true;
  },
  isTTY: false,
});
seal(process, 'stdout', writer(1));
seal(process, 'stderr', writer(2));
seal(process, 'stdin', undefined);
// Route stray console output to stderr so fd 1 carries only protocol frames.
seal(globalThis, 'console', new Console({ stdout: writer(2), stderr: writer(2), ignoreErrors: false }));
void readFileSync;
