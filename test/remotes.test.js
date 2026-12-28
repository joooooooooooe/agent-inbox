'use strict';

// Two real servers on this machine: "near" shows "far" as a remote, the way
// one machine shows another. A third remote points at a closed port, and a
// fourth presents the wrong token.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const store = require('../lib/store');

const SERVER = path.join(__dirname, '..', 'server.js');
const TOKEN = 'shared-test-token-0123456789';
const children = [];
const dirs = [];

function tempStore(name, network) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `agent-inbox-${name}-`));
  dirs.push(dir);
  fs.mkdirSync(path.join(dir, 'requests'), { recursive: true });
  if (network) fs.writeFileSync(path.join(dir, 'network.json'), JSON.stringify(network));
  return dir;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startServer(dir) {
  const port = await freePort();
  const proc = spawn(process.execPath, [SERVER], {
    env: { ...process.env, AGENT_INBOX_DATA_DIR: dir, AGENT_INBOX_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(proc);
  await new Promise((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', (b) => { out += b; if (out.includes('listening on')) resolve(); });
    proc.stderr.on('data', (b) => { out += b; });
    proc.on('exit', (code) => reject(new Error(`server exited (${code}): ${out}`)));
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 10000).unref();
  });
  return `http://127.0.0.1:${port}`;
}

function request(base, pathname, { method = 'GET', host, token, body } = {}) {
  const url = new URL(pathname, base);
  const headers = {};
  if (host) headers.Host = host;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: url.hostname, port: url.port, path: url.pathname + url.search, method, headers,
      setHost: !host, agent: false,
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(text) }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const question = (title) => ({
  project: 'game', agent: 'test-agent', title, ask: `${title}?`, response: { type: 'text' },
});

let far, farDir, near, nearDir, farQuestion, nearQuestion;

test.before(async () => {
  farDir = tempStore('far', { name: 'far', token: TOKEN });
  fs.writeFileSync(path.join(farDir, 'projects.json'),
    JSON.stringify({ schema_version: 1, projects: { game: { name: 'The Game', repo: farDir } } }));
  far = await startServer(farDir);
  const closed = await freePort();
  nearDir = tempStore('near', {
    name: 'near',
    token: TOKEN,
    remotes: [
      { name: 'far', url: far },
      { name: 'gone', url: `http://127.0.0.1:${closed}` },
      { name: 'impostor', url: far, token: 'not-the-shared-token' },
    ],
  });
  near = await startServer(nearDir);
  // Agents write files; the servers only read them.
  farQuestion = store.createRequest(farDir, question('Filed on far'));
  nearQuestion = store.createRequest(nearDir, question('Filed on near'));
});

test.after(() => {
  for (const c of children) { try { c.kill(); } catch (_) { /* already gone */ } }
  for (const d of dirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) { /* best effort */ } }
});

test('a token admits a caller whatever its Host header; a wrong token never does', async () => {
  const port = new URL(far).port;
  assert.equal((await request(far, '/api/state', { host: `inbox.example:${port}` })).status, 403);
  assert.equal((await request(far, '/api/state', { host: `inbox.example:${port}`, token: TOKEN })).status, 200);
  assert.equal((await request(far, '/api/state', { token: 'wrong-token-of-length' })).status, 401);
  assert.equal((await request(far, '/api/state')).status, 200); // the page here needs no token
});

test('remote questions appear beside local ones, labelled by machine', async () => {
  const { status, json } = await request(near, '/api/state');
  assert.equal(status, 200);
  assert.equal(json.machine, 'near');
  const local = json.requests.find((r) => r.id === nearQuestion.id);
  const remote = json.requests.find((r) => r.id === farQuestion.id);
  assert.equal(local.machine, undefined);
  assert.equal(remote.machine, 'far');
  assert.equal(json.requests.filter((r) => r.id === farQuestion.id).length, 1);
  const farSummary = json.remotes.find((r) => r.name === 'far');
  assert.equal(farSummary.status, 'online');
  assert.equal(farSummary.projects.projects.game.name, 'The Game');
});

test('an unreachable remote shows as offline and the rest still load', async () => {
  const { status, json } = await request(near, '/api/state');
  assert.equal(status, 200);
  const gone = json.remotes.find((r) => r.name === 'gone');
  assert.equal(gone.status, 'offline');
  assert.match(gone.error, /gone is unreachable/);
  assert.ok(json.requests.some((r) => r.id === nearQuestion.id));

  const answer = await request(near, `/api/remotes/gone/requests/${farQuestion.id}/answer`,
    { method: 'POST', body: { value: 'x' } });
  assert.equal(answer.status, 502);
  assert.match(answer.json.error, /nothing was changed/);
});

test('a remote that refuses the token is reported, not hidden', async () => {
  const { json } = await request(near, '/api/state');
  const impostor = json.remotes.find((r) => r.name === 'impostor');
  assert.equal(impostor.status, 'error');
  assert.match(impostor.error, /refused this machine's token/);
});

test('answering a remote question writes it into the remote store only', async () => {
  const res = await request(near, `/api/remotes/far/requests/${farQuestion.id}/answer`,
    { method: 'POST', body: { value: 'Answered from near' } });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const onFar = JSON.parse(fs.readFileSync(path.join(farDir, 'requests', `${farQuestion.id}.json`), 'utf8'));
  assert.equal(onFar.status, 'answered');
  assert.equal(onFar.answer.value, 'Answered from near');
  assert.equal(fs.existsSync(path.join(nearDir, 'requests', `${farQuestion.id}.json`)), false);
  assert.match(fs.readFileSync(path.join(farDir, 'answers', 'game.md'), 'utf8'), /Answered from near/);
});

test('a message sent to a remote project is filed on that machine', async () => {
  const res = await request(near, '/api/remotes/far/submissions',
    { method: 'POST', body: { project: 'game', message: 'Please look at the jump height.' } });
  assert.equal(res.status, 201, JSON.stringify(res.json));
  const id = res.json.submission.id;
  assert.ok(fs.readdirSync(path.join(farDir, 'submissions')).some((f) => f.includes(id)));
  const { json } = await request(near, '/api/state');
  assert.equal(json.submissions.find((s) => s.id === id).machine, 'far');
});

test('only known remotes and record actions are forwarded', async () => {
  const body = { value: 'x' };
  assert.equal((await request(near, `/api/remotes/nowhere/requests/${farQuestion.id}/answer`, { method: 'POST', body })).status, 404);
  assert.equal((await request(near, '/api/remotes/far/requests', { method: 'POST', body: question('Sneaky') })).status, 404);
  assert.equal((await request(near, '/api/remotes/far/check', { method: 'POST', body: { project: 'game' } })).status, 404);
});

test('?local=1 leaves remotes out, so two machines never fetch each other in a loop', async () => {
  const { json } = await request(near, '/api/state?local=1');
  assert.equal(json.remotes, undefined);
  assert.ok(json.requests.every((r) => r.machine === undefined));
});

test('a server set to accept other machines will not start without a token', async () => {
  const dir = tempStore('open', { listen: '0.0.0.0' });
  const proc = spawn(process.execPath, [SERVER], {
    env: { ...process.env, AGENT_INBOX_DATA_DIR: dir, AGENT_INBOX_PORT: String(await freePort()) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(proc);
  let err = '';
  proc.stderr.on('data', (b) => { err += b; });
  const code = await new Promise((resolve) => proc.on('exit', resolve));
  assert.equal(code, 1);
  assert.match(err, /token.*required/);
});

test('an agent check here shows what was filed on the other machine, and says which machines it could not read', () => {
  const filed = require('../lib/submissions').create(farDir, { project: 'game', title: 'Notes from far', message: 'Seen while playing' });
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', 'agent.js'), 'check', 'game', '--data-dir', nearDir], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const machines = Object.fromEntries(JSON.parse(run.stdout).other_machines.map((m) => [m.machine, m]));
  const shown = machines.far.submissions.find((s) => s.id === filed.id);
  assert.equal(shown?.message, 'Seen while playing');
  assert.equal(machines.gone.status, 'offline');
  assert.equal(machines.impostor.status, 'error');
});

// Last, because it stops the far server.
test('when a machine stops answering, its cards stay listed with the time they date from', async () => {
  const before = (await request(near, '/api/state')).json;
  const farIds = (state) => state.requests.filter((r) => r.machine === 'far').map((r) => r.id);
  assert.ok(farIds(before).length > 0);
  const stopped = new Promise((resolve) => { children[0].on('exit', resolve); });
  children[0].kill();
  await stopped;
  const { json } = await request(near, '/api/state');
  const summary = json.remotes.find((r) => r.name === 'far');
  assert.equal(summary.status, 'offline');
  assert.ok(Date.now() - Date.parse(summary.as_of) < 60000);
  assert.deepEqual(farIds(json), farIds(before));
  // An agent's check never passes old records off as current.
  const { remotes } = require('../lib/network').loadConfig(nearDir);
  const [seenByAgent] = await require('../lib/network').remoteSubmissions(remotes, 'game');
  assert.deepEqual([seenByAgent.status, seenByAgent.submissions], ['offline', undefined]);
});
