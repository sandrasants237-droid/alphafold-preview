const { existsSync, readFileSync, mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { basename, dirname, join } = require('node:path');
const { tmpdir } = require('node:os');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { runInNewContext } = require('node:vm');
const assert = require('node:assert/strict');
const test = require('node:test');

test('manifest restricts page access to AlphaFold Server', () => {
  const manifest = JSON.parse(readFileSync(join(__dirname, '../extension/manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.content_scripts.flatMap((script) => script.matches), ['https://alphafoldserver.com/*']);
  assert.deepEqual(manifest.permissions ?? [], []);
  for (const file of [manifest.background.service_worker, ...manifest.content_scripts.flatMap((script) => script.js)]) {
    assert.ok(existsSync(join(__dirname, '../extension', file)), `Missing extension entry file ${file}`);
  }
});

test('background owns its tabs and can cancel before a worker loads', async () => {
  const script = readFileSync(join(__dirname, '../extension/background.js'), 'utf8');
  let listener;
  let created;
  const sent = [];
  const browser = {
    action: { onClicked: { addListener() {} } },
    runtime: { id: 'fixture', onMessage: { addListener: (callback) => { listener = callback; } } },
    tabs: {
      onRemoved: { addListener() {} },
      create: async (options) => { created = options; return { id: 22 }; },
      get: async (id) => ({ id, openerTabId: id === 22 ? 11 : 99, windowId: 33 }),
      sendMessage: async (_id, msg) => {
        sent.push(msg.action);
        throw new Error('Could not establish connection. Receiving end does not exist.');
      },
    },
  };
  runInNewContext(script, { chrome: browser, setTimeout: (callback) => setTimeout(callback, 5) });
  const sender = { id: 'fixture', frameId: 0, url: 'https://alphafoldserver.com/', tab: { id: 11, windowId: 33 } };
  const dispatch = (action, tabId) => new Promise((resolve) => listener({ action, tabId }, sender, resolve));
  assert.equal(listener({ action: 'create' }, { ...sender, url: 'https://other.example/' }, () => {}), undefined);
  assert.equal((await dispatch('create')).tabId, 22);
  assert.equal(created.url, 'https://alphafoldserver.com/');
  assert.equal(created.active, false);
  assert.equal(created.openerTabId, 11);
  assert.equal((await dispatch('prepare', 55)).ok, false);
  assert.equal((await dispatch('submit', 55)).ok, false);
  assert.equal(sent.length, 0);
  assert.equal((await dispatch('submit', 22)).code, 'SUBMIT_UNCERTAIN');
  const running = dispatch('prepare', 22);
  await dispatch('stop', 22);
  assert.equal((await running).ok, false);
  assert.equal((await dispatch('submit', 22)).code, 'SUBMIT_BLOCKED');
  assert.deepEqual(sent, ['worker-submit', 'worker-prepare', 'worker-stop']);
});

test('Chromium DOM: preview regressions and opt-in batch submission', (t) => {
  const exe = [process.env.BROWSER_EXE, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
    .filter(Boolean).find(existsSync);
  assert.ok(exe, 'A Chrome/Chromium executable is required. Set BROWSER_EXE.');
  const temp = realpathSync(tmpdir());
  const profile = mkdtempSync(join(temp, 'af-preview-fixture-'));
  t.after(() => {
    try {
      const target = realpathSync(profile);
      if (dirname(target) === temp && basename(target).startsWith('af-preview-fixture-')) {
        rmSync(target, { recursive: true, maxRetries: 4, retryDelay: 250 });
      }
    }
    catch { t.diagnostic(`Temporary test profile retained: ${profile}`); }
  });
  const result = spawnSync(exe, ['--headless', '--disable-background-networking', '--no-first-run',
    '--no-default-browser-check', `--user-data-dir=${profile}`, '--virtual-time-budget=160000', '--dump-dom',
    pathToFileURL(join(__dirname, 'fixture.html')).href], { encoding: 'utf8', timeout: 45000 });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  const report = /<pre id="report">([^<]*)<\/pre>/.exec(result.stdout)?.[1] ?? '';
  t.diagnostic(report);
  assert.match(report, /ALL TESTS PASSED/);
});
