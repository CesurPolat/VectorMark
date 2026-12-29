import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const source = readFileSync(new URL('../src/background.js', import.meta.url), 'utf8')
  .replace(/^import .*;\r?\n/gm, '');

function event() {
  const listeners = [];
  return { addListener: fn => listeners.push(fn), fire: (...args) => listeners.forEach(fn => fn(...args)) };
}

function runtime(firefox = false, modernClose = true, savedUrls = new Set()) {
  const calls = [];
  const badgeUpdates = [];
  const chrome = {
    runtime: { onConnect: event(), onInstalled: event(), onStartup: event(), onMessage: event() },
    commands: { onCommand: event() },
    tabs: {
      onActivated: event(),
      onUpdated: event(),
      query: async () => []
    },
    action: {
      setBadgeText: details => badgeUpdates.push(['text', { ...details }]),
      setBadgeBackgroundColor: details => badgeUpdates.push(['color', { ...details }])
    },
    sidePanel: firefox ? undefined : {
      open: async options => calls.push(['open', options]),
      close: modernClose ? async options => calls.push(['close', options]) : undefined,
      setOptions: async options => calls.push(['options', options]),
      setPanelBehavior: async () => {}
    }
  };
  const browser = firefox ? {
    sidebarAction: { open() {}, toggle: async () => calls.push(['toggle']) },
    commands: { update: async options => calls.push(['shortcut', options]) }
  } : undefined;
  vm.runInNewContext(source, {
    chrome, browser, console,
    databaseOperations: {}, registerDatabaseBridge() {},
    getSettings: async () => ({ sidePanelShortcut: 'Alt+Shift+O', popupShortcut: 'Ctrl+Shift+D' }),
    isUrlExist: async url => savedUrls.has(url)
  });
  return { chrome, calls, badgeUpdates };
}

test('Chrome opens, closes, reopens and isolates browser windows', async () => {
  const { chrome, calls } = runtime();
  const press = windowId => chrome.runtime.onMessage.fire(
    { type: 'open-side-panel-shortcut' }, { tab: { id: 7, windowId } });
  press(1);
  const port = { name: 'vectormark-panel:1', onDisconnect: event() };
  chrome.runtime.onConnect.fire(port);
  press(1);
  press(2);
  port.onDisconnect.fire();
  press(1);
  assert.deepEqual(calls.map(call => call[0]), ['open', 'close', 'open', 'open']);
  assert.equal(calls[1][1].windowId, 1);
});

test('older Chrome waits for disable before re-enabling the panel', async () => {
  const { chrome, calls } = runtime(false, false);
  chrome.runtime.onConnect.fire({ name: 'vectormark-panel:1', onDisconnect: event() });
  chrome.runtime.onMessage.fire({ type: 'open-side-panel-shortcut' }, { tab: { id: 7, windowId: 1 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].enabled, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[1][1].enabled, true);
});

test('Firefox toggles directly from native command and configures saved shortcut', async () => {
  const { chrome, calls } = runtime(true);
  chrome.commands.onCommand.fire('toggle-sidebar');
  assert.equal(calls[0][0], 'toggle');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[1][1].shortcut, 'Alt+Shift+O');
  assert.equal(calls[2][1].name, '_execute_action');
  assert.equal(calls[2][1].shortcut, 'Ctrl+Shift+D');
  chrome.runtime.onInstalled.fire();
  chrome.runtime.onStartup.fire();
});

test('Firefox manifest loads background imports as modules; content script is classic', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.firefox.json', import.meta.url)));
  assert.equal(manifest.background.type, 'module');
  assert.ok(manifest.commands['toggle-sidebar']);
  new vm.Script(readFileSync(new URL(`../dist/firefox/${manifest.content_scripts[0].js[0]}`, import.meta.url), 'utf8'));
});

test('tabs.onUpdated updates badge for active SPA/page navigations without webNavigation', async () => {
  const { chrome, badgeUpdates } = runtime(false, true, new Set(['https://saved.example/']));

  // Inactive tab should be ignored
  chrome.tabs.onUpdated.fire(1, { url: 'https://saved.example/' }, { active: false, url: 'https://saved.example/' });
  // SPA URL change on active bookmarked tab sets green badge
  chrome.tabs.onUpdated.fire(2, { url: 'https://saved.example/' }, { active: true, url: 'https://saved.example/' });
  // Full reload on active unbookmarked tab clears badge
  chrome.tabs.onUpdated.fire(2, { status: 'loading' }, { active: true, url: 'https://unsaved.example/' });
  // Internal browser URL or missing URL should be ignored safely
  chrome.tabs.onUpdated.fire(2, { url: 'chrome://extensions' }, { active: true, url: 'chrome://extensions' });
  chrome.tabs.onUpdated.fire(2, { status: 'loading' }, { active: true });

  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(badgeUpdates, [
    ['text', { text: ' ' }],
    ['color', { color: '#7af93b' }],
    ['text', { text: '' }]
  ]);
});

test('Chrome and Firefox manifests sync version and omit unused permissions', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  const chromeManifest = JSON.parse(readFileSync(new URL('../manifest.chrome.json', import.meta.url)));
  const firefoxManifest = JSON.parse(readFileSync(new URL('../manifest.firefox.json', import.meta.url)));

  assert.equal(chromeManifest.version, pkg.version);
  assert.equal(firefoxManifest.version, pkg.version);

  for (const manifest of [chromeManifest, firefoxManifest]) {
    assert.equal(manifest.web_accessible_resources, undefined);
    for (const forbidden of ['scripting', 'activeTab', 'webNavigation']) {
      assert.equal(manifest.permissions.includes(forbidden), false, `unexpected permission: ${forbidden}`);
    }
  }
});
