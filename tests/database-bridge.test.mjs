import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';

const source = readFileSync(new URL('../src/services/databaseBridge.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const context = { exports: {}, crypto: webcrypto };
vm.runInNewContext(compiled, context);
const { createDatabaseClient, registerDatabaseBridge } = context.exports;

function setup({ privateWindow = true, firefox = true } = {}) {
  const listeners = new Set();
  let sender = { id: 'vectormark', url: 'moz-extension://test/src/popup/popup.html' };
  const api = {
    extension: { inIncognitoContext: privateWindow },
    runtime: {
      id: 'vectormark', getURL: () => 'moz-extension://test/',
      getManifest: () => firefox ? { browser_specific_settings: {} } : {},
      onMessage: {
        addListener(fn) { listeners.add(fn); },
        removeListener(fn) { listeners.delete(fn); }
      },
      sendMessage(message, callback) {
        for (const listener of [...listeners]) listener(structuredClone(message), sender, callback);
      }
    }
  };
  return { api, listeners, setSender(value) { sender = value; } };
}

test('private Firefox CRUD executes on background instead of private IndexedDB', async () => {
  const { api } = setup();
  const rows = new Map();
  registerDatabaseBridge({
    save: async (url, title) => { rows.set(url, title); return 'saved'; },
    read: async url => rows.get(url),
    remove: async url => rows.delete(url)
  }, api);
  const fail = () => { throw new Error('Private IndexedDB must not be used'); };
  const client = createDatabaseClient({ save: fail, read: fail, remove: fail }, api);
  assert.equal(await client.save('https://example.com', 'Example'), 'saved');
  assert.equal(await client.read('https://example.com'), 'Example');
  await client.remove('https://example.com');
  assert.equal(rows.size, 0);
});

test('normal Firefox and Chrome keep local storage path', () => {
  const local = { read() {} };
  assert.equal(createDatabaseClient(local, setup({ privateWindow: false }).api), local);
  assert.equal(createDatabaseClient(local, setup({ firefox: false }).api), local);
});

test('private Firefox routes progress to the matching call and removes completed listeners', async () => {
  const { api, listeners } = setup();
  registerDatabaseBridge({
    scan: async (label, report) => {
      report(`${label}:start`);
      await Promise.resolve();
      report(`${label}:finish`);
      if (label === 'second') throw new Error('Scan failed');
      return label;
    }
  }, api);
  const client = createDatabaseClient({ scan() {} }, api);
  const first = [];
  const second = [];
  const results = await Promise.allSettled([
    client.scan('first', event => first.push(event)),
    client.scan('second', event => second.push(event))
  ]);
  assert.equal(results[0].value, 'first');
  assert.match(results[1].reason.message, /Scan failed/);
  assert.deepEqual(first, ['first:start', 'first:finish']);
  assert.deepEqual(second, ['second:start', 'second:finish']);
  assert.equal(listeners.size, 1);
});

test('content script and unknown operation cannot mutate the collection', async () => {
  const harness = setup();
  let writes = 0;
  const local = { save: async () => { writes++; } };
  registerDatabaseBridge(local, harness.api);
  const client = createDatabaseClient(local, harness.api);
  harness.setSender({ id: 'vectormark', url: 'https://example.com' });
  await assert.rejects(client.save(), /Invalid database request/);
  harness.setSender({ id: 'vectormark', url: 'moz-extension://test/src/popup/popup.html' });
  const response = await new Promise(resolve => harness.api.runtime.sendMessage({
    type: 'vectormark-database-request', method: 'constructor', args: []
  }, resolve));
  assert.equal(response.ok, false);
  assert.equal(writes, 0);
});

test('permanent private mode reports storage failure without false success', async () => {
  const { api } = setup();
  registerDatabaseBridge({ read: async () => { throw { name: 'DatabaseClosedError' }; } }, api);
  const client = createDatabaseClient({ read() {} }, api);
  await assert.rejects(client.read(), /Always use private browsing mode is not supported/);
});
