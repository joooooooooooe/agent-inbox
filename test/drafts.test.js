'use strict';

// Unsent text must survive whatever happens to its card. This drives the real
// page in headless Chrome against a stub server whose state the tests change.
// Skipped where there is no Chrome, or no built-in WebSocket (Node below 22).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PUBLIC = path.join(__dirname, '..', 'public');
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((p) => p && fs.existsSync(p));
const skip = !CHROME ? 'Chrome not found' : typeof WebSocket === 'undefined' ? 'no built-in WebSocket' : false;

const question = (id, response) => ({
  id, machine: 'far', project: 'demo', title: id, ask: 'What did you see?', status: 'open',
  agent: 'tester', created: '2026-01-01T00:00:00.000Z', response,
});
const CHECKLIST = { type: 'checklist', options: [{ key: 'one', label: 'One' }, { key: 'two', label: 'Two' }] };

let farOnline = true;
let farListedAsOf = null;   // set while far is down but its last known cards are still listed
let answerStatus = 200;
let requests = [];
let submissions = [];

function currentState() {
  return {
    machine: 'near', page_version: 'v1', projects: { projects: {} }, invalid: [],
    requests: farOnline || farListedAsOf ? requests : [],
    submissions: farOnline || farListedAsOf ? submissions : [],
    remotes: [farOnline ? { name: 'far', status: 'online', projects: null }
      : { name: 'far', status: 'offline', error: 'far did not answer within 2.5s', ...(farListedAsOf && { as_of: farListedAsOf }) }],
  };
}

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (pathname === '/api/state') return json(200, currentState());
  if (req.method === 'POST') {
    req.resume();
    return req.on('end', () => {
      if (answerStatus !== 200) return json(answerStatus, { error: 'far did not answer within 2.5s' });
      const id = pathname.split('/')[5];
      requests = requests.map((r) => (r.id === id ? { ...r, status: 'answered' } : r));
      return json(200, { mirror_warnings: [] });
    });
  }
  const file = path.join(PUBLIC, pathname === '/' ? 'index.html' : path.basename(pathname));
  if (!fs.existsSync(file)) return json(404, {});
  res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'application/javascript' : 'text/html; charset=utf-8' });
  return res.end(fs.readFileSync(file));
});

let chrome;
let socket;
let profile;
let base;
let nextId = 0;
const pending = new Map();

function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function page(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
  return result.value;
}

async function until(expression) {
  for (let i = 0; i < 100; i++) {
    try { if (await page(expression)) return; } catch (_) { /* page is loading */ }
    await new Promise((r) => { setTimeout(r, 50); });
  }
  throw new Error(`timed out waiting for: ${expression}`);
}

const LOADED = "document.readyState === 'complete' && document.querySelectorAll('#request-list .row').length > 0";
const NOTES = "document.querySelector('#detail textarea')";
const open = (id) => page(`selectRequest('far/${id}')`);
const refresh = () => page('fetchState()');

async function load() {
  await page('window.__old = true');
  await send('Page.navigate', { url: base });
  await until(`!window.__old && ${LOADED}`);
}

// Real key input, so the page sees the same events as when a person types.
async function type(selector, text) {
  await page(`document.querySelector(${JSON.stringify(selector)}).focus()`);
  await send('Input.insertText', { text });
}

test.before(async () => {
  if (skip) return;
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/`;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-inbox-chrome-'));
  chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu',
    ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const port = await new Promise((resolve, reject) => {
    let out = '';
    chrome.stderr.on('data', (b) => {
      out += b;
      const m = /ws:\/\/127\.0\.0\.1:(\d+)\//.exec(out);
      if (m) resolve(m[1]);
    });
    chrome.on('exit', () => reject(new Error(`Chrome exited: ${out}`)));
    setTimeout(() => reject(new Error(`Chrome did not start: ${out}`)), 30000).unref();
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  socket.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.error) waiter.reject(new Error(msg.error.message)); else waiter.resolve(msg.result);
  };
});

test.after(async () => {
  if (skip) return;
  if (socket) {
    const exited = new Promise((r) => { chrome.on('exit', r); });
    send('Browser.close').catch(() => {});
    await exited;
    socket.close();
  } else if (chrome) chrome.kill();
  server.closeAllConnections();
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (_) { /* temp */ }
});

test.beforeEach(async () => {
  if (skip) return;
  farOnline = true;
  farListedAsOf = null;
  answerStatus = 200;
  requests = [question('card-a', CHECKLIST), question('card-b', { type: 'text' })];
  submissions = [{ id: 'sub-a', machine: 'far', project: 'demo', title: 'sub-a', message: 'hello', status: 'submitted',
    priority: 'planned', created: '2026-01-01T00:00:00.000Z', revision: 1, events: [] }];
  await send('Page.navigate', { url: base });
  await until(LOADED);
  await page('localStorage.clear()');
  await load();
});

test('an open card and its text stay put while its machine is unreachable', { skip }, async () => {
  await open('card-a');
  await page("document.querySelector('#detail input[value=two]').click()");
  await type('#detail textarea', 'paragraphs of notes');
  await page(`window.__box = ${NOTES}`);

  farOnline = false;
  await refresh();
  assert.equal(await page(`window.__box === ${NOTES} && document.activeElement === window.__box`), true);
  await type('#detail textarea', ' and more');
  assert.match(await page("document.querySelector('#gone-hint').textContent"), /far is not responding/);

  farOnline = true;
  await refresh();
  assert.equal(await page(`${NOTES}.value`), 'paragraphs of notes and more');
  assert.equal(await page("document.querySelector('#detail input[value=two]').checked"), true);
  assert.equal(await page("document.querySelector('#gone-hint') === null"), true);
});

test('an answer survives opening another card and reloading the page', { skip }, async () => {
  await open('card-a');
  await page("document.querySelector('#detail input[value=two]').click()");
  await type('#detail textarea', 'first card');
  await open('card-b');
  await type('#detail textarea', 'second card');

  await open('card-a');
  assert.equal(await page(`${NOTES}.value`), 'first card');
  await load();
  await open('card-a');
  assert.equal(await page(`${NOTES}.value`), 'first card');
  assert.deepEqual(await page("[...document.querySelectorAll('#detail input:checked')].map((i) => i.value)"), ['two']);
  await open('card-b');
  assert.equal(await page(`${NOTES}.value`), 'second card');
});

test('a failed submit keeps the text, and a successful one clears the draft', { skip }, async () => {
  await open('card-a');
  await type('#detail textarea', 'keep me');
  answerStatus = 502;
  await page("document.querySelector('#detail .btn.primary').click()");
  await until("!document.querySelector('#detail .form-error').hidden");
  farOnline = false;
  await refresh();
  assert.equal(await page(`${NOTES}.value`), 'keep me');

  farOnline = true;
  answerStatus = 200;
  await refresh();
  await page("document.querySelector('#detail .btn.primary').click()");
  await until(`${NOTES} === null`);
  assert.equal(await page("Object.keys(localStorage).filter((k) => k.includes('draft')).length"), 0);
});

test('text typed in another card while a submit is saving is not disturbed', { skip }, async () => {
  await open('card-a');
  await page("document.querySelector('#detail .btn.primary').click(); selectRequest('far/card-b')");
  await type('#detail textarea', 'typed meanwhile');
  await page(`window.__box = ${NOTES}`);
  await until("state.requests.some((r) => r.id === 'card-a' && r.status === 'answered')");
  assert.equal(await page(`window.__box === ${NOTES} && window.__box.value`), 'typed meanwhile');
});

test('an unsent reply and an unsent new message survive closing and reloading', { skip }, async () => {
  await open('sub-a');
  await type('#intake-reply', 'my reply');
  await page("document.querySelector('#btn-new').click()");
  await type('#intake-message', 'a new idea');
  await page("document.querySelector('#intake-cancel').click(); document.querySelector('#btn-new').click()");
  assert.equal(await page("document.querySelector('#intake-message').value"), 'a new idea');
  await load();
  await page("document.querySelector('#btn-new').click()");
  assert.equal(await page("document.querySelector('#intake-message').value"), 'a new idea');
  await page("document.querySelector('#intake-cancel').click()");
  await open('sub-a');
  assert.equal(await page("document.querySelector('#intake-reply').value"), 'my reply');
});

test('during a short stall the cards stay listed, open and answerable', { skip }, async () => {
  await open('card-a');
  await type('#detail textarea', 'typing');
  await page(`window.__box = ${NOTES}`);
  farOnline = false;
  farListedAsOf = '2026-01-01T12:00:00.000Z';
  await refresh();
  assert.equal(await page("document.querySelectorAll('#request-list .row').length"), 2);
  assert.match(await page("document.querySelector('#remote-banner').textContent"),
    /far did not answer within 2\.5s\. Showing its questions and messages as of \d/);
  assert.equal(await page(`window.__box === ${NOTES} && document.querySelector('#gone-hint') === null`), true);
  await open('card-b');
  await type('#detail textarea', 'opened during the stall');
  farOnline = true;
  await refresh();
  assert.equal(await page(`${NOTES}.value`), 'opened during the stall');
  assert.equal(await page("document.querySelector('#remote-banner').hidden"), true);
});
