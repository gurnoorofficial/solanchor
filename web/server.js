#!/usr/bin/env node
// Web UI server for Solana hash anchoring.
//   - serves web/public (static)
//   - serves the browser build of @solana/web3.js at /vendor/solana-web3.js
//   - POST /rpc/<cluster>: whitelisted JSON-RPC proxy to the public Solana RPC
// No private keys ever touch the server: signing happens in the user's wallet.
//
// Run: node web/server.js   (PORT / HOST env vars override 5001 / 0.0.0.0)

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 5001;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const ANCHORS_FILE = path.join(__dirname, 'data', 'anchors.json');
const WEB3_BUNDLE = path.join(__dirname, '..', 'node_modules', '@solana', 'web3.js', 'lib', 'index.iife.min.js');

const UPSTREAMS = {
  devnet: process.env.RPC_DEVNET || 'https://api.devnet.solana.com',
  'mainnet-beta': process.env.RPC_MAINNET || 'https://api.mainnet-beta.solana.com',
};

const ALLOWED_METHODS = new Set([
  'getLatestBlockhash', 'getBlockHeight', 'getSlot', 'getEpochInfo', 'getBlockTime', 'getBalance',
  'getTransaction', 'getSignatureStatuses', 'getSignaturesForAddress', 'getRecentPerformanceSamples',
  'getVersion', 'getHealth', 'getFeeForMessage', 'getMinimumBalanceForRentExemption', 'isBlockhashValid',
  'sendTransaction', 'simulateTransaction', 'requestAirdrop', 'getAccountInfo', 'getGenesisHash',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
};

function readLocalConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'config.local.json'), 'utf-8')); } catch { return {}; /* optional file */ }
}

// Public client config. WalletConnect project ID: env var or web/config.local.json (gitignored).
function loadConfig() {
  const file = readLocalConfig();
  return { walletConnectProjectId: String(process.env.WALLETCONNECT_PROJECT_ID || file.walletConnectProjectId || '').trim() };
}

/* ---- Shared anchor history, stored on this server in web/data/anchors.json ----
   Anyone can read it; adding or removing needs the admin key (ANCHORS_ADMIN_KEY or
   "adminKey" in config.local.json). Every signature is checked on-chain here, so the
   list only ever holds real, successful memo transactions. */
function adminKeyOk(req) {
  const key = String(process.env.ANCHORS_ADMIN_KEY || readLocalConfig().adminKey || '');
  const given = String(req.headers['x-admin-key'] || '');
  if (!key || given.length !== key.length) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
}

function loadAnchors() {
  try { const v = JSON.parse(fs.readFileSync(ANCHORS_FILE, 'utf-8')); return Array.isArray(v) ? v : []; } catch { return []; }
}

function saveAnchors(list) {
  fs.mkdirSync(path.dirname(ANCHORS_FILE), { recursive: true });
  const tmp = `${ANCHORS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(list, null, 2));
  fs.renameSync(tmp, ANCHORS_FILE);
}

const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

async function rpcCall(cluster, method, params) {
  const body = JSON.parse((await fetchUpstream(cluster, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))).text);
  if (body.error) throw new Error(body.error.message || 'RPC error');
  return body.result;
}

function memoFromTx(tx) {
  const ixs = [...tx.transaction.message.instructions, ...((tx.meta && tx.meta.innerInstructions) || []).flatMap((i) => i.instructions)];
  for (const ix of ixs) if (ix.program === 'spl-memo' && typeof ix.parsed === 'string') return ix.parsed;
  for (const line of (tx.meta && tx.meta.logMessages) || []) {
    const m = line.match(/Program log: Memo \(len \d+\): "(.*)"/);
    if (m) return m[1];
  }
  return null;
}

async function lookupAnchor(sig) {
  for (const cluster of ['mainnet-beta', 'devnet']) {
    const tx = await rpcCall(cluster, 'getTransaction', [sig, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 0 }]);
    if (!tx) continue;
    if (tx.meta && tx.meta.err) throw new Error('failed on-chain');
    const memo = memoFromTx(tx);
    if (memo === null) throw new Error('no memo, not an anchor');
    const payer = tx.transaction.message.accountKeys[0];
    return {
      hash: memo, signature: sig, cluster, slot: tx.slot, blockTime: tx.blockTime ?? null,
      payer: typeof payer === 'string' ? payer : payer.pubkey, source: 'server',
      createdAt: tx.blockTime ? tx.blockTime * 1000 : Date.now(),
    };
  }
  throw new Error('not found on Mainnet or Devnet');
}

async function handleAnchors(req, res, pathname) {
  if (req.method === 'GET') return sendJson(res, 200, { anchors: loadAnchors() });
  if (!adminKeyOk(req)) return sendJson(res, 401, { error: 'admin key required' });
  if (pathname === '/api/anchors/check') return sendJson(res, 200, { ok: true });

  if (req.method === 'DELETE') {
    const sig = pathname.slice('/api/anchors/'.length);
    const list = loadAnchors();
    const next = list.filter((a) => a.signature !== sig);
    if (next.length === list.length) return sendJson(res, 404, { error: 'not in the list' });
    saveAnchors(next);
    return sendJson(res, 200, { anchors: next });
  }

  if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }
  const sigs = [...new Set(Array.isArray(body.signatures) ? body.signatures.map((s) => String(s).trim()).filter(Boolean) : [])];
  if (!sigs.length || sigs.length > 50) return sendJson(res, 400, { error: 'send 1 to 50 signatures' });

  const have = new Set(loadAnchors().map((a) => a.signature));
  const added = [], skipped = [];
  for (const sig of sigs) {
    if (!SIG_RE.test(sig)) { skipped.push({ signature: sig, reason: 'not a signature' }); continue; }
    if (have.has(sig)) { skipped.push({ signature: sig, reason: 'already in history' }); continue; }
    try { added.push(await lookupAnchor(sig)); have.add(sig); } catch (err) { skipped.push({ signature: sig, reason: err.message }); }
  }
  // Re-read after the (slow) lookups so a concurrent add is not lost.
  const time = (a) => (a.blockTime ? a.blockTime * 1000 : a.createdAt);
  const list = [...added, ...loadAnchors().filter((a) => !added.some((n) => n.signature === a.signature))].sort((a, b) => time(b) - time(a));
  if (added.length) saveAnchors(list);
  return sendJson(res, 200, { added, skipped, anchors: list });
}

const MAX_BODY = 256 * 1024;
const RATE_LIMIT = 240; // requests per minute per IP
const hits = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const entry = hits.get(ip) || { start: now, count: 0 };
  if (now - entry.start > 60_000) { entry.start = now; entry.count = 0; }
  entry.count++;
  hits.set(ip, entry);
  return entry.count > RATE_LIMIT;
}
setInterval(() => { const cutoff = Date.now() - 120_000; for (const [ip, e] of hits) if (e.start < cutoff) hits.delete(ip); }, 60_000).unref();

// Behind a reverse proxy every connection arrives from loopback, so without this
// all visitors would share one rate-limit bucket. X-Forwarded-For is only trusted
// when the immediate peer is local (or listed in TRUSTED_PROXIES) — a direct
// client could otherwise spoof the header and evade the limit entirely.
const TRUSTED_PROXIES = new Set(
  (process.env.TRUSTED_PROXIES || '127.0.0.1,::1,::ffff:127.0.0.1').split(',').map((s) => s.trim()).filter(Boolean)
);

function clientIp(req) {
  const peer = req.socket.remoteAddress || 'unknown';
  if (!TRUSTED_PROXIES.has(peer)) return peer;
  const fwd = req.headers['x-forwarded-for'];
  if (!fwd) return peer;
  // The proxy APPENDS the address it saw, so the right-most entry is the only one
  // it vouches for. Taking the left-most would let a client spoof the header and
  // hand itself a fresh bucket on every request.
  const chain = String(fwd).split(',').map((s) => s.trim()).filter(Boolean);
  return chain[chain.length - 1] || peer;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...headers,
  });
  res.end(body);
}

function sendJson(res, status, obj) {
  send(res, status, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

// The public RPCs now and then drop or stall a connection, and rate-limit with 429.
// Retry those a couple of times with a short per-try timeout. sendTransaction is
// never retried here: the wallet flow already handles its own resends.
async function fetchUpstream(cluster, body, retry = true) {
  const tries = retry ? 3 : 1;
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(UPSTREAMS[cluster], {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(retry ? 10_000 : 20_000),
      });
      if ((r.status === 429 || r.status >= 500) && i < tries) throw new Error(`upstream ${r.status}`);
      return { status: r.status, text: await r.text() };
    } catch (err) {
      if (i >= tries) throw err;
      await new Promise((ok) => setTimeout(ok, 400 * i));
    }
  }
}

async function handleRpc(req, res, cluster) {
  const upstream = UPSTREAMS[cluster];
  if (!upstream) return sendJson(res, 404, { error: 'unknown cluster' });
  let payload;
  try { payload = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid JSON body' }); }

  const calls = Array.isArray(payload) ? payload : [payload];
  if (calls.length === 0 || calls.length > 20) return sendJson(res, 400, { error: 'bad batch size' });
  for (const call of calls) {
    if (!call || typeof call.method !== 'string' || !ALLOWED_METHODS.has(call.method)) {
      return sendJson(res, 403, { error: `method not allowed: ${call && call.method}` });
    }
  }

  try {
    const retry = !calls.some((c) => c.method === 'sendTransaction');
    const { status, text } = await fetchUpstream(cluster, JSON.stringify(payload), retry);
    send(res, status, text, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  } catch (err) {
    sendJson(res, 502, { error: `upstream RPC failed: ${err.message}` });
  }
}

function serveFile(req, res, filePath, cacheControl) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain' });
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    if (req.headers['if-none-match'] === etag) return send(res, 304, '');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': cacheControl,
      ETag: etag,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const ip = clientIp(req);
  if (rateLimited(ip)) return sendJson(res, 429, { error: 'rate limited, slow down' });

  const url = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);

  try {
    if (pathname.startsWith('/rpc/') && req.method === 'POST') {
      return await handleRpc(req, res, pathname.slice('/rpc/'.length));
    }
    if (pathname === '/api/config') return sendJson(res, 200, loadConfig());
    if (pathname === '/api/anchors' || pathname.startsWith('/api/anchors/')) return await handleAnchors(req, res, pathname);
    if (pathname === '/api/health') return sendJson(res, 200, { ok: true, clusters: Object.keys(UPSTREAMS), time: Date.now() });
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'method not allowed' });
    if (pathname === '/vendor/solana-web3.js') return serveFile(req, res, WEB3_BUNDLE, 'public, max-age=86400');

    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.join(PUBLIC_DIR, rel);
    if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden');
    return serveFile(req, res, filePath, 'no-cache');
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, HOST, () => console.log(`Solana anchor UI listening on http://${HOST}:${PORT}`));
