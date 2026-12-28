'use strict';

// Optional multi-machine mode, off unless <data-dir>/network.json exists.
// Each machine keeps its own store; this lets servers read and answer each
// other's records over HTTP with a shared token. The page never sees a token.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('./store');

const CONFIG_FILE = 'network.json';
const DEFAULT_LISTEN = '127.0.0.1';
const MIN_TOKEN_LENGTH = 16;
const NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;
const REMOTE_TIMEOUT_MS = 2500;
// A remote that just failed is reported offline without retrying for this
// long, so a machine that is switched off does not slow every refresh.
const OFFLINE_RETRY_MS = 10 * 1000;
// A busy machine misses the odd refresh. Its last known records stay listed
// for this long, marked with their time, instead of vanishing and coming back.
const KEEP_LISTED_MS = 5 * 60 * 1000;

// Only actions on an existing record may be forwarded: no creating
// questions, no agent check, and no chaining on to a further remote.
const FORWARDABLE = /^\/(requests\/[^/]+\/(answer|status|archive)|submissions|submissions\/[^/]+\/(operator|read)|file)$/;
const REMOTE_ROUTE = /^\/api\/remotes\/([^/]+)(\/.*)$/;

class ConfigError extends Error {}

function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h === '::1' || h.startsWith('127.') || h.startsWith('::ffff:127.');
}

function defaultName() {
  const cleaned = String(os.hostname() || '').replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40);
  return NAME_RE.test(cleaned) ? cleaned : 'this-machine';
}

function parseRemoteUrl(raw, label) {
  let url;
  try {
    url = new URL(String(raw));
  } catch (_) {
    throw new ConfigError(`${label}: "${raw}" is not a URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError(`${label}: url must start with http:// or https://`);
  }
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) {
    throw new ConfigError(`${label}: url must be just scheme, host and port, like http://192.168.1.20:7717`);
  }
  return url.origin;
}

function nameError(label) {
  return new ConfigError(`${label}: "name" may use letters, digits, ".", "_" and "-" (at most 40)`);
}

// No file means loopback only and no remotes, exactly as before. A file that
// cannot be understood stops the server: guessing could expose the store.
function loadConfig(dataDir) {
  const file = path.join(dataDir, CONFIG_FILE);
  const base = { file, name: defaultName(), listen: DEFAULT_LISTEN, token: null, remotes: [], exists: false };
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return base;
    throw new ConfigError(`cannot read ${file}: ${err.message}`);
  }
  let json;
  try {
    json = JSON.parse(raw.replace(/^﻿/, ''));
  } catch (err) {
    throw new ConfigError(`${file} is not valid JSON: ${err.message}`);
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new ConfigError(`${file} must contain a JSON object`);
  }

  const config = { ...base, exists: true };
  if (json.name !== undefined) {
    if (typeof json.name !== 'string' || !NAME_RE.test(json.name)) throw nameError(file);
    config.name = json.name;
  }
  if (json.listen !== undefined) {
    if (typeof json.listen !== 'string' || !json.listen.trim()) {
      throw new ConfigError(`${file}: "listen" must be an address such as "127.0.0.1" or "0.0.0.0"`);
    }
    config.listen = json.listen.trim();
  }
  if (json.token !== undefined && json.token !== null && json.token !== '') {
    if (typeof json.token !== 'string') throw new ConfigError(`${file}: "token" must be a string`);
    config.token = json.token;
  }
  if (!isLoopbackHost(config.listen)) {
    if (!config.token) {
      throw new ConfigError(
        `${file}: "listen" is "${config.listen}", which accepts other machines, so "token" is required`,
      );
    }
    if (config.token.length < MIN_TOKEN_LENGTH) {
      throw new ConfigError(`${file}: "token" must be at least ${MIN_TOKEN_LENGTH} characters`);
    }
  }

  if (json.remotes !== undefined) {
    if (!Array.isArray(json.remotes)) throw new ConfigError(`${file}: "remotes" must be a list`);
    const seen = new Set([config.name.toLowerCase()]);
    config.remotes = json.remotes.map((r, i) => {
      const label = `${file}: remotes[${i}]`;
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw new ConfigError(`${label} must be an object`);
      if (typeof r.name !== 'string' || !NAME_RE.test(r.name)) throw nameError(label);
      if (seen.has(r.name.toLowerCase())) {
        throw new ConfigError(`${label}: the name "${r.name}" is already used by this machine or another remote`);
      }
      seen.add(r.name.toLowerCase());
      const token = typeof r.token === 'string' && r.token ? r.token : config.token;
      if (!token) throw new ConfigError(`${label}: no token; set "token" on the remote or at the top level`);
      return { name: r.name, url: parseRemoteUrl(r.url, label), token };
    });
  }
  return config;
}

function tokensEqual(a, b) {
  // Hashing first makes the comparison constant-time whatever the lengths.
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function bearer(req) {
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || '').trim());
  return m ? m[1].trim() : null;
}

// Returns null to let a request through, or { status, error } to refuse it.
// A presented token decides alone, so a wrong one is refused even locally.
// Tokenless calls must come from this machine and pass the Host check.
function authorize(req, pathname, { token, hostAllowed }) {
  const presented = bearer(req);
  if (presented !== null) {
    if (token && tokensEqual(presented, token)) return null;
    return { status: 401, error: 'unauthorized: wrong token' };
  }
  if (!isLoopbackHost(req.socket && req.socket.remoteAddress)) {
    return { status: 401, error: 'unauthorized: calls from other machines need the inbox token' };
  }
  if (pathname.startsWith('/api/') && !hostAllowed(req)) {
    return { status: 403, error: 'forbidden: unexpected Host header' };
  }
  return null;
}

function isTimeout(err) {
  return !!err && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

async function callRemote(remote, apiPath, { method = 'GET', body } = {}) {
  const headers = { Authorization: `Bearer ${remote.token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${remote.url}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS),
    redirect: 'error',
  });
  let data;
  try {
    data = await res.json();
  } catch (err) {
    if (isTimeout(err)) throw err;
    data = { error: `${remote.name} returned an unreadable response (HTTP ${res.status})` };
  }
  return { status: res.status, data };
}

function describeFailure(remote, err) {
  if (isTimeout(err)) {
    return `${remote.name} did not answer within ${REMOTE_TIMEOUT_MS / 1000}s`;
  }
  const cause = err && err.cause ? err.cause : err;
  const code = cause && cause.code ? ` (${cause.code})` : '';
  return `${remote.name} is unreachable${code}`;
}

// The state after a forwarded action, given that action's response.
function withResult(state, { request, submission }) {
  const next = { ...state, requests: state.requests.slice(), submissions: (state.submissions || []).slice() };
  const put = (list, record, keep) => {
    const at = list.findIndex((r) => r.id === record.id);
    list.splice(at < 0 ? list.length : at, at < 0 ? 0 : 1, ...(keep ? [record] : []));
  };
  if (request && request.id) put(next.requests, store.forDisplay(request), !request.archived);
  if (submission && submission.id) put(next.submissions, submission, true);
  return next;
}

function createRemotes(remotes, { now = Date.now } = {}) {
  const byName = new Map(remotes.map((r) => [r.name.toLowerCase(), r]));
  const health = new Map(); // name -> { retryAt, error } after a failure
  const known = new Map(); // name -> { state, at } from its last good refresh
  const writes = new Map(); // name -> number of actions forwarded

  function markOffline(remote, err) {
    const error = describeFailure(remote, err);
    health.set(remote.name, { retryAt: now() + OFFLINE_RETRY_MS, error });
    return error;
  }

  // Not online, but with its last known records while they are recent enough.
  function missed(remote, status, error) {
    const last = known.get(remote.name);
    if (!last || now() - last.at > KEEP_LISTED_MS) return { name: remote.name, status, error };
    return { name: remote.name, status, error, state: last.state, as_of: new Date(last.at).toISOString() };
  }

  async function fetchOne(remote) {
    const h = health.get(remote.name);
    if (h && h.retryAt > now()) return missed(remote, 'offline', h.error);
    const writesBefore = writes.get(remote.name);
    let result;
    try {
      result = await callRemote(remote, '/api/state?local=1');
    } catch (err) {
      return missed(remote, 'offline', markOffline(remote, err));
    }
    health.delete(remote.name);
    if (result.status === 401) {
      known.delete(remote.name);
      return { name: remote.name, status: 'error', error: `${remote.name} refused this machine's token` };
    }
    if (result.status !== 200 || !result.data || !Array.isArray(result.data.requests)) {
      const detail = result.data && result.data.error ? `: ${result.data.error}` : '';
      return missed(remote, 'error', `${remote.name} answered HTTP ${result.status}${detail}`);
    }
    // A refresh that an action overtook may still show the record as it was
    // before, so it must not replace the copy that has the result.
    if (writes.get(remote.name) === writesBefore) known.set(remote.name, { state: result.data, at: now() });
    return { name: remote.name, status: 'online', state: result.data };
  }

  // Adds each remote's records to a local state, tagged with their machine.
  async function addTo(state) {
    const results = await Promise.all(remotes.map(fetchOne));
    state.remotes = [];
    for (const r of results) {
      const summary = { name: r.name, status: r.status };
      if (r.error) summary.error = r.error;
      if (r.as_of) summary.as_of = r.as_of;
      if (r.state) {
        summary.projects = r.state.projects || null;
        const tag = (rec) => ({ ...rec, machine: r.name });
        state.requests.push(...r.state.requests.map(tag));
        state.submissions.push(...(r.state.submissions || []).map(tag));
        state.invalid.push(...(r.state.invalid || []).map((i) => ({ ...i, file: `${r.name}: ${i.file}` })));
      }
      state.remotes.push(summary);
    }
    return state;
  }

  // null when pathname is not /api/remotes/...; else a target or an error.
  function route(pathname) {
    const m = REMOTE_ROUTE.exec(pathname);
    if (!m) return null;
    let name;
    try { name = decodeURIComponent(m[1]); } catch (_) { return { status: 400, error: 'malformed machine name' }; }
    const remote = byName.get(name.toLowerCase());
    if (!remote) return { status: 404, error: `no remote machine called "${name}"` };
    if (!FORWARDABLE.test(m[2])) return { status: 404, error: 'not found' };
    return { remote, apiPath: `/api${m[2]}` };
  }

  // The write happens on the machine that holds the record, so the answer
  // lands in the store the asking agent reads.
  async function forward(target, body) {
    const { remote, apiPath } = target;
    try {
      const result = await callRemote(remote, apiPath, { method: 'POST', body });
      health.delete(remote.name);
      if (result.status === 401) {
        return { status: 502, data: { error: `${remote.name} refused this machine's token` } };
      }
      if (result.status < 300) {
        writes.set(remote.name, (writes.get(remote.name) || 0) + 1);
        const last = known.get(remote.name);
        if (last) known.set(remote.name, { ...last, state: withResult(last.state, result.data || {}) });
      }
      return result;
    } catch (err) {
      const error = markOffline(remote, err);
      // A timed-out write may still have landed; a refused connection did not.
      const outcome = isTimeout(err)
        ? 'it may or may not have been saved there; check again once it responds.'
        : 'nothing was changed there. Try again when it is back.';
      return { status: 502, data: { error: `${error}; ${outcome}` } };
    }
  }

  const fetchAll = () => Promise.all(remotes.map(fetchOne));

  return { list: remotes, addTo, route, forward, fetchAll };
}

// For the agent helper: what the operator filed for this project on another
// machine. It stays stored there; a machine that cannot be read is reported,
// never passed over, so silence always means there is nothing.
async function remoteSubmissions(remotes, project) {
  return (await createRemotes(remotes).fetchAll()).map((result) => {
    if (result.status !== 'online') return { machine: result.name, status: result.status, error: result.error };
    const open = (result.state.submissions || []).filter((s) => ['submitted', 'checking', 'waiting'].includes(s.status) &&
      (s.project === project || s.project === 'unassigned'));
    const now = open.filter((s) => s.priority !== 'later');
    return { machine: result.name, status: 'online', total: now.length, later: open.length - now.length,
      submissions: now.map((s) => ({ id: s.id, project: s.project, title: s.title, priority: s.priority, status: s.status,
        revision: s.revision, created: s.created, message: s.message })) };
  });
}

module.exports = {
  CONFIG_FILE,
  ConfigError,
  MIN_TOKEN_LENGTH,
  OFFLINE_RETRY_MS,
  KEEP_LISTED_MS,
  isLoopbackHost,
  loadConfig,
  authorize,
  createRemotes,
  remoteSubmissions,
};
