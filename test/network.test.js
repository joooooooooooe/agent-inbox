'use strict';

// lib/network.js on its own: reading network.json and the request gate.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
