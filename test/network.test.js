'use strict';

// lib/network.js on its own: reading network.json and the request gate.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const network = require('../lib/network');

const TOKEN = 'a-test-token-long-enough';
const SOME_URL = 'http://127.0.0.1:1';

function withConfig(json) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-inbox-network-'));
  if (json !== undefined) {
    fs.writeFileSync(path.join(dir, network.CONFIG_FILE), typeof json === 'string' ? json : JSON.stringify(json));
  }
  test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('no network.json means loopback only and no remotes', () => {
  const config = network.loadConfig(withConfig());
  assert.equal(config.listen, '127.0.0.1');
  assert.equal(config.token, null);
  assert.deepEqual(config.remotes, []);
});

test('listening beyond loopback requires a long enough token', () => {
  assert.throws(() => network.loadConfig(withConfig({ listen: '0.0.0.0' })), /token.*required/);
  assert.throws(() => network.loadConfig(withConfig({ listen: '0.0.0.0', token: 'short' })), /at least 16/);
  const config = network.loadConfig(withConfig({ listen: '0.0.0.0', token: TOKEN }));
  assert.equal(config.listen, '0.0.0.0');
});

test('remotes inherit the top-level token unless they name their own', () => {
  const config = network.loadConfig(withConfig({
    name: 'desk',
    token: TOKEN,
    remotes: [
      { name: 'laptop', url: 'http://192.168.1.20:7717/' },
      { name: 'server', url: 'https://inbox.example:8443', token: 'another-token' },
    ],
  }));
  assert.deepEqual(config.remotes, [
    { name: 'laptop', url: 'http://192.168.1.20:7717', token: TOKEN },
    { name: 'server', url: 'https://inbox.example:8443', token: 'another-token' },
  ]);
});

test('a network.json that cannot be understood is refused, not guessed at', () => {
  const remote = (r) => withConfig({ name: 'desk', token: TOKEN, remotes: [r] });
  assert.throws(() => network.loadConfig(withConfig('{ not json')), /not valid JSON/);
  assert.throws(() => network.loadConfig(withConfig({ remotes: [{ name: 'x', url: SOME_URL }] })), /no token/);
  assert.throws(() => network.loadConfig(remote({ name: 'x', url: `ftp:${SOME_URL.slice(5)}` })), /http/);
  assert.throws(() => network.loadConfig(remote({ name: 'x', url: `${SOME_URL}/api` })), /just scheme/);
  assert.throws(() => network.loadConfig(remote({ name: 'a/b', url: SOME_URL })), /"name"/);
  assert.throws(() => network.loadConfig(remote({ name: 'DESK', url: SOME_URL })), /already used/);
});

function fakeReq(remoteAddress, headers = {}) {
  return { socket: { remoteAddress }, headers };
}
const hostOk = () => true;
const hostBad = () => false;

test('another machine needs the token for every path, pages included', () => {
  const lan = '192.168.1.30';
  for (const p of ['/', '/api/state']) {
    assert.equal(network.authorize(fakeReq(lan), p, { token: TOKEN, hostAllowed: hostOk }).status, 401);
  }
  assert.equal(network.authorize(fakeReq(lan, { authorization: 'Bearer wrong-token-value' }), '/api/state',
    { token: TOKEN, hostAllowed: hostOk }).status, 401);
  assert.equal(network.authorize(fakeReq(lan, { authorization: `Bearer ${TOKEN}` }), '/api/state',
    { token: TOKEN, hostAllowed: hostBad }), null);
});

test('without a token configured, no presented token is accepted', () => {
  assert.equal(network.authorize(fakeReq('192.168.1.30', { authorization: 'Bearer anything' }), '/api/state',
    { token: null, hostAllowed: hostOk }).status, 401);
});

test('this machine keeps the Host check, and a wrong token is refused here too', () => {
  for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(network.authorize(fakeReq(addr), '/api/state', { token: TOKEN, hostAllowed: hostOk }), null);
    assert.equal(network.authorize(fakeReq(addr), '/api/state', { token: TOKEN, hostAllowed: hostBad }).status, 403);
    assert.equal(network.authorize(fakeReq(addr), '/', { token: TOKEN, hostAllowed: hostBad }), null);
  }
  assert.equal(network.authorize(fakeReq('127.0.0.1', { authorization: 'Bearer nope' }), '/api/state',
    { token: TOKEN, hostAllowed: hostOk }).status, 401);
});

test('only actions on existing records are forwarded to a remote', () => {
  const remotes = network.createRemotes([{ name: 'laptop', url: SOME_URL, token: TOKEN }]);
  assert.equal(remotes.route('/api/state'), null);
  assert.equal(remotes.route('/api/remotes/laptop/requests/abc/answer').apiPath, '/api/requests/abc/answer');
  assert.equal(remotes.route('/api/remotes/LAPTOP/submissions').apiPath, '/api/submissions');
  assert.equal(remotes.route('/api/remotes/laptop/file').apiPath, '/api/file');
  assert.equal(remotes.route('/api/remotes/other/submissions').status, 404);
  for (const p of ['/api/remotes/laptop/requests', '/api/remotes/laptop/check',
    '/api/remotes/laptop/remotes/x/submissions', '/api/remotes/laptop/requests/a/b/answer']) {
    assert.equal(remotes.route(p).status, 404, p);
  }
});

// A remote the tests can stall, and a clock they can move.
async function remoteUnderTest(t) {
  const far = { reply: null, body: null, hold: null };
  const requests = ['a', 'b'].map((id) => ({ id, project: 'game', title: id, ask: 'Q?', status: 'open', response: { type: 'text' } }));
  far.state = () => ({ projects: { projects: {} }, requests, submissions: [{ id: 'sub-a', project: 'game', status: 'submitted', events: [] }], invalid: [] });
  const server = http.createServer(async (req, res) => {
    req.resume();
    const reply = far.reply || { status: 200, body: far.state() };
    if (far.hold && req.method === 'GET') await far.hold;
    if (reply === 'drop') return req.socket.destroy();
    res.writeHead(reply.status, { 'Content-Type': 'application/json' });
    if (reply.stall) return res.write('{');
    return res.end(JSON.stringify(reply.body));
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  far.clock = Date.parse('2026-01-01T12:00:00.000Z');
  far.remotes = network.createRemotes([{ name: 'far', url: `http://127.0.0.1:${server.address().port}`, token: TOKEN }],
    { now: () => far.clock });
  far.view = async () => {
    const state = await far.remotes.addTo({ requests: [], submissions: [], invalid: [] });
    return { ...state.remotes[0], ids: state.requests.map((r) => r.id), state };
  };
  far.act = (route, body) => {
    far.reply = { status: 200, body };
    return far.remotes.forward(far.remotes.route(`/api/remotes/far/${route}`), {});
  };
  return far;
}

test('a remote that stalls keeps its last known records listed, dated, then drops them', async (t) => {
  const far = await remoteUnderTest(t);
  const seen = await far.view();
  assert.deepEqual([seen.status, seen.as_of, seen.ids], ['online', undefined, ['a', 'b']]);

  far.reply = 'drop';
  far.clock += 3000;
  const stalled = await far.view();
  assert.deepEqual([stalled.status, stalled.as_of, stalled.ids], ['offline', '2026-01-01T12:00:00.000Z', ['a', 'b']]);
  assert.match(stalled.error, /far is unreachable/);
  assert.deepEqual(stalled.state.requests, seen.state.requests, 'the records themselves are unchanged');
  assert.equal(stalled.state.submissions.length, 1);
  assert.ok(stalled.projects);

  far.clock += network.KEEP_LISTED_MS;
  const gone = await far.view();
  assert.deepEqual([gone.status, gone.as_of, gone.ids], ['offline', undefined, []]);

  far.reply = null;
  far.clock += network.OFFLINE_RETRY_MS;
  assert.deepEqual((await far.view()).ids, ['a', 'b']);
});

test('a remote error keeps the last known records; a refused token does not', async (t) => {
  const far = await remoteUnderTest(t);
  await far.view();
  far.reply = { status: 500, body: { error: 'broken' } };
  const broken = await far.view();
  assert.deepEqual([broken.status, broken.ids], ['error', ['a', 'b']]);
  far.reply = { status: 401, body: {} };
  assert.deepEqual((await far.view()).ids, []);
  far.reply = 'drop';
  assert.deepEqual((await far.view()).ids, []);
});

test('a response that stops halfway counts as not answering', async (t) => {
  const far = await remoteUnderTest(t);
  await far.view();
  far.reply = { status: 200, stall: true };
  const view = await far.view();
  assert.equal(view.status, 'offline');
  assert.match(view.error, /did not answer within/);
  assert.deepEqual(view.ids, ['a', 'b']);
});

test('what was done to a record shows even if its machine stalls right after', async (t) => {
  const far = await remoteUnderTest(t);
  await far.view();
  const answered = { ...far.state().requests[0], status: 'answered', answer: { value: 'x', answered_at: '2026-01-01T12:00:01.000Z' } };
  await far.act('requests/a/answer', { request: answered, mirror_warnings: [] });
  await far.act('submissions/sub-a/read', { submission: { id: 'sub-a', project: 'game', status: 'submitted', events: [], seen_event: 0 } });
  await far.act('submissions', { submission: { id: 'sub-new', project: 'game', status: 'submitted', events: [] } });
  far.reply = 'drop';
  const view = await far.view();
  const a = view.state.requests.find((r) => r.id === 'a');
  assert.deepEqual([a.status, a.settled_at, a.machine], ['answered', '2026-01-01T12:00:01.000Z', 'far']);
  assert.deepEqual(view.state.submissions.map((s) => [s.id, s.seen_event]), [['sub-a', 0], ['sub-new', undefined]]);

  await far.act('requests/a/archive', { request: { ...answered, archived: true } });
  far.reply = 'drop';
  assert.deepEqual((await far.view()).ids, ['b']);
});

test('a refresh that began before an answer does not bring the open card back', async (t) => {
  const far = await remoteUnderTest(t);
  await far.view();
  let release;
  far.hold = new Promise((r) => { release = r; });
  const early = far.view(); // answered with the state from before the answer
  await new Promise((r) => { setTimeout(r, 100); });
  await far.act('requests/a/answer', { request: { ...far.state().requests[0], status: 'answered' } });
  far.hold = null;
  release();
  await early;
  far.reply = 'drop';
  assert.equal((await far.view()).state.requests.find((r) => r.id === 'a').status, 'answered');
});
