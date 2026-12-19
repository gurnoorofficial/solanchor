/* SolAnchor — browser UI for anchoring hashes on Solana via the SPL Memo program.
 * Signing always happens in the user's wallet (or a devnet-only burner key);
 * the server only serves this UI and proxies whitelisted read/broadcast RPC calls. */
(() => {
  'use strict';

  const { Connection, PublicKey, Transaction, TransactionInstruction, Keypair, LAMPORTS_PER_SOL } = solanaWeb3;
  const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
  const MAX_MEMO_BYTES = 566;
  const CLUSTERS = {
    devnet: { label: 'Devnet', rpc: '/rpc/devnet', query: '?cluster=devnet' },
    'mainnet-beta': { label: 'Mainnet', rpc: '/rpc/mainnet-beta', query: '' },
  };
  const LS = { cluster: 'solanchor.cluster', history: 'solanchor.history.v1', admin: 'solanchor.adminKey', burner: 'solanchor.burner.devnet' };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const enc = new TextEncoder();
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (s, a = 6, b = 6) => (s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);
  const isHex = (s) => /^[0-9a-f]+$/i.test(s);

  function lsGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; }
  }
  function lsSet(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } }

  const S = {
    cluster: lsGet(LS.cluster, 'devnet') in CLUSTERS ? lsGet(LS.cluster, 'devnet') : 'devnet',
    wallet: null,       // { kind, name, publicKey, sign(tx) }
    mode: 'hash',
    payload: '',
    payloadKind: '',
    fileHash: '',
    fileMeta: '',
    busy: false,
    balance: null,
    wcProjectId: '',    // from /api/config (WalletConnect Cloud / Reown project ID)
  };

  const conns = {};
  function getConn(cluster = S.cluster) {
    if (!conns[cluster]) conns[cluster] = new Connection(location.origin + CLUSTERS[cluster].rpc, { commitment: 'confirmed' });
    return conns[cluster];
  }
  const explorer = (sig, cluster = S.cluster) => `https://explorer.solana.com/tx/${sig}${CLUSTERS[cluster].query}`;

  /* ---------------------------------------------------------------- toasts / clipboard */
  function toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    $('#toasts').append(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 350); }, kind === 'err' ? 6500 : 3200);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else throw new Error('insecure');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0';
      document.body.append(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
    }
    toast('Copied to clipboard', 'ok');
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn');
    if (btn && !btn.disabled) {
      const r = btn.getBoundingClientRect();
      const size = Math.max(r.width, r.height);
      const dot = document.createElement('span');
      dot.className = 'ripple';
      dot.style.cssText = `width:${size}px;height:${size}px;left:${e.clientX - r.left - size / 2}px;top:${e.clientY - r.top - size / 2}px`;
      btn.append(dot);
      setTimeout(() => dot.remove(), 650);
    }
    const c = e.target.closest('[data-copy]');
    if (c) copyText(c.dataset.copy);
  });

  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest && e.target.closest('.card');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${e.clientX - r.left}px`);
    card.style.setProperty('--my', `${e.clientY - r.top}px`);
  }, { passive: true });

  /* ---------------------------------------------------------------- hash art (identicon) */
  function hashArt(seed) {
    const hex = isHex(seed) && seed.length >= 16 ? seed.toLowerCase() : Sha256.ofText(seed);
    const bytes = [];
    for (let i = 0; i + 1 < hex.length; i += 2) bytes.push(parseInt(hex.substr(i, 2), 16));
    const base = (bytes[0] * 360) / 256;
    const hues = [base, (base + 75) % 360, (base + 165) % 360];
    let cells = '';
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 4; c++) {
        const b = bytes[(r * 4 + c + 1) % bytes.length];
        if (b % 5 === 0) continue;
        const fill = `hsl(${hues[b % 3].toFixed(0)} 88% ${52 + (b % 4) * 5}%)`;
        cells += `<rect x="${c * 10}" y="${r * 10}" width="9" height="9" rx="2.6" fill="${fill}"/>`;
        cells += `<rect x="${(7 - c) * 10}" y="${r * 10}" width="9" height="9" rx="2.6" fill="${fill}"/>`;
      }
    }
    return `<svg viewBox="0 0 79 79" xmlns="http://www.w3.org/2000/svg"><rect width="79" height="79" fill="hsl(${base.toFixed(0)} 45% 13%)"/>${cells}</svg>`;
  }

  /* ---------------------------------------------------------------- confetti */
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function confetti() {
    if (reduceMotion) return;
    const cv = $('#fx');
    const ctx = cv.getContext('2d');
    cv.width = innerWidth; cv.height = innerHeight;
    const colors = ['#9945ff', '#14f195', '#00c2ff', '#ff4d9d', '#ffb020'];
    const parts = Array.from({ length: 150 }, () => ({
      x: innerWidth / 2 + (Math.random() - 0.5) * 240, y: innerHeight * 0.4,
      vx: (Math.random() - 0.5) * 16, vy: -Math.random() * 15 - 4,
      s: Math.random() * 7 + 4, c: colors[(Math.random() * colors.length) | 0], r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4,
    }));
    let frames = 0;
    (function tick() {
      ctx.clearRect(0, 0, cv.width, cv.height);
      for (const p of parts) {
        p.vy += 0.35; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
        ctx.globalAlpha = Math.max(0, 1 - frames / 130);
        ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
        ctx.restore();
      }
      if (++frames < 130) requestAnimationFrame(tick); else ctx.clearRect(0, 0, cv.width, cv.height);
    })();
  }

  /* ---------------------------------------------------------------- routing */
  const VIEWS = ['anchor', 'verify', 'history', 'guide'];
  function moveInk() {
    const on = $('#tabs a.on');
    const ink = $('#tabInk');
    if (!on) return;
    ink.style.left = `${on.offsetLeft}px`;
    ink.style.width = `${on.offsetWidth}px`;
  }

  function route() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [pathPart, query = ''] = raw.split('?');
    const [name, ...rest] = pathPart.split('/');
    const view = VIEWS.includes(name) ? name : 'anchor';
    for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
    $$('#tabs a').forEach((a) => a.classList.toggle('on', a.dataset.view === view));
    moveInk();
    // The full hero belongs on the landing view; elsewhere it collapses to a strip
    // so the actual content starts above the fold.
    document.body.classList.toggle('compact', view !== 'anchor');
    document.body.dataset.view = view;
    if (view === 'history') renderHistory();
    if (view === 'verify' && rest[0]) {
      const q = new URLSearchParams(query);
      if (q.get('c') in CLUSTERS && q.get('c') !== S.cluster) setCluster(q.get('c'));
      $('#sigInput').value = rest[0];
      if (q.get('h')) $('#expectInput').value = q.get('h');
      updateExpectHint();
      runVerify();
    }
  }

  /* ---------------------------------------------------------------- cluster */
  function setCluster(cluster) {
    S.cluster = cluster;
    lsSet(LS.cluster, cluster);
    document.body.classList.toggle('mainnet', cluster === 'mainnet-beta');
    $('#mainnetBar').hidden = cluster !== 'mainnet-beta';
    $$('#clusterSwitch button').forEach((b) => b.classList.toggle('on', b.dataset.cluster === cluster));
    $('#heroNet').textContent = CLUSTERS[cluster].label;
    $('#rowNet').textContent = CLUSTERS[cluster].label;
    if (S.wallet && S.wallet.devnetOnly && cluster !== 'devnet') {
      S.wallet = null;
      toast('This key is devnet-only on an insecure (http) page — disconnected', 'err');
    }
    S.balance = null;
    resetStats();
    updateWalletUI();
    refreshBalance();
    pollStats();
  }

  /* ---------------------------------------------------------------- live network stats */
  let statsToken = 0;
  // Rolls the digits instead of snapping, so the strip reads as live telemetry.
  function setNum(id, value, format) {
    const el = $(id);
    Ambient.count(el, value, format);
    const box = el.parentElement;
    box.classList.remove('tick'); void box.offsetWidth; box.classList.add('tick');
  }
  function resetStats() {
    statsToken++;
    ['#stSlot', '#stTps', '#stHeight', '#stPing'].forEach((id) => { Ambient.count($(id), NaN); $(id).textContent = '—'; });
    $('#stSpark path').setAttribute('d', '');
  }
  async function pollStats() {
    const token = ++statsToken;
    const c = getConn();
    try {
      const t0 = performance.now();
      const slot = await c.getSlot('confirmed');
      const ping = Math.round(performance.now() - t0);
      const [samples, height] = await Promise.all([c.getRecentPerformanceSamples(15), c.getBlockHeight('confirmed')]);
      if (token !== statsToken) return;
      const series = samples.reverse().map((s) => (s.numNonVoteTransactions ?? s.numTransactions) / s.samplePeriodSecs);
      const tps = series[series.length - 1] || 0;
      setNum('#stSlot', slot);
      setNum('#stHeight', height);
      setNum('#stTps', tps);
      setNum('#stPing', ping, (v) => `${Math.round(v)} ms`);
      const max = Math.max(...series, 1);
      const pts = series.map((v, i) => `${((i / Math.max(series.length - 1, 1)) * 100).toFixed(2)},${(22 - (v / max) * 20).toFixed(2)}`);
      const line = pts.length ? `M${pts.join(' L')}` : '';
      $('#stSpark path.line').setAttribute('d', line);
      // Close the same path down to the baseline for the gradient fill.
      $('#stSpark path.area').setAttribute('d', line ? `${line} L100,24 L0,24 Z` : '');
    } catch { /* transient RPC hiccup; try again on the next tick */ }
  }

  /* ---------------------------------------------------------------- wallet */
  function detectProviders() {
    const found = [];
    const seen = new Set();
    const add = (name, icon, provider) => { if (provider && !seen.has(provider)) { seen.add(provider); found.push({ name, icon, provider }); } };
    if (window.phantom?.solana?.isPhantom) add('Phantom', '👻', window.phantom.solana);
    if (window.solflare?.isSolflare) add('Solflare', '🔆', window.solflare);
    if (window.backpack?.isBackpack) add('Backpack', '🎒', window.backpack);
    if (window.solana) add(window.solana.isPhantom ? 'Phantom' : 'Browser wallet', '👛', window.solana);
    return found;
  }

  function walletFromProvider(name, provider) {
    return {
      kind: 'extension', name, provider, publicKey: provider.publicKey,
      sign: (tx) => provider.signTransaction(tx),
    };
  }

  async function connectExtension(name, provider) {
    const res = await provider.connect();
    const pk = new PublicKey((res && res.publicKey ? res.publicKey : provider.publicKey).toString());
    S.wallet = { ...walletFromProvider(name, provider), publicKey: pk };
    if (provider.on) {
      provider.on('disconnect', () => { if (S.wallet && S.wallet.provider === provider) disconnectWallet(); });
      provider.on('accountChanged', (next) => {
        if (S.wallet && S.wallet.provider === provider) {
          if (next) { S.wallet.publicKey = new PublicKey(next.toString()); refreshBalance(); updateWalletUI(); } else disconnectWallet();
        }
      });
    }
  }

  /* USB hardware wallets (bundle: vendor/hw.js -> global HW). Path matches the CLI defaults for account 0. */
  const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (h) => parseInt(h, 16));
  const hwReady = () => !!(window.isSecureContext && window.HW);

  function hwError(err) {
    const code = err && err.statusCode;
    const msg = (err && err.message) || String(err);
    if (code === 0x6985 || code === 0x6986 || /denied by the user|rejected/i.test(msg)) return 'Rejected on the device.';
    if (code === 0x6d00 || code === 0x6e00 || code === 0x6e01 || /CLA_NOT_SUPPORTED|INS_NOT_SUPPORTED/i.test(msg)) return 'Open the Solana app on your Ledger, then try again.';
    if (code === 0x5515 || /locked/i.test(msg)) return 'Unlock your device (enter the PIN) and try again.';
    if ((err && err.name === 'TransportOpenUserCancelled') || /no device selected|popup closed|cancelled|canceled/i.test(msg)) return 'No device selected / cancelled.';
    if (/access denied|unable to claim|in use|failed to open|disconnected/i.test(msg)) return 'Could not talk to the device — close Ledger Live / other tabs using it, replug the cable and reconnect.';
    return null;
  }

  async function connectLedger(account) {
    const path = `44'/501'/${account}'/0'`;
    const dev = await HW.connectLedger(path);
    const pk = new PublicKey(dev.publicKey);
    S.wallet = {
      kind: 'ledger', name: 'Ledger', publicKey: pk, path, close: dev.close,
      sign: async (tx) => { tx.addSignature(pk, await dev.sign(tx.serializeMessage())); return tx; },
    };
  }

  async function connectTrezor(account) {
    const path = `m/44'/501'/${account}'/0'`;
    const pk = new PublicKey(await HW.trezorAddress(path));
    S.wallet = {
      kind: 'trezor', name: 'Trezor', publicKey: pk, path,
      sign: async (tx) => { tx.addSignature(pk, fromHex(await HW.trezorSign(path, toHex(tx.serializeMessage())))); return tx; },
    };
  }

  /* Import a secret key (kept in memory only — never persisted or sent anywhere). */
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function b58decode(str) {
    const bytes = [0];
    for (const ch of str) {
      const v = B58.indexOf(ch);
      if (v < 0) throw new Error('Not valid base58 — expected a base58 key or a JSON array.');
      let carry = v;
      for (let j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 255; carry >>= 8; }
      while (carry) { bytes.push(carry & 255); carry >>= 8; }
    }
    for (const ch of str) { if (ch === '1') bytes.push(0); else break; }
    return Uint8Array.from(bytes.reverse());
  }

  function keypairFromSecret(input) {
    const text = input.trim();
    if (!text) throw new Error('Paste a secret key first.');
    if (/^[a-z]+(\s+[a-z]+){11,23}$/i.test(text)) throw new Error('Seed phrases are not supported — export the private key instead.');
    let bytes;
    if (text.startsWith('[')) {
      let arr;
      try { arr = JSON.parse(text); } catch { throw new Error('That JSON array is not valid.'); }
      bytes = Uint8Array.from(arr);
    } else bytes = b58decode(text.replace(/["'\s]/g, ''));
    if (bytes.length === 64) return Keypair.fromSecretKey(bytes);
    if (bytes.length === 32) return Keypair.fromSeed(bytes);
    throw new Error(`Expected a 64-byte secret key (or 32-byte seed), got ${bytes.length} bytes.`);
  }

  function importKey(input) {
    const kp = keypairFromSecret(input);
    S.wallet = {
      kind: 'imported', name: 'Imported key', publicKey: kp.publicKey,
      devnetOnly: !window.isSecureContext, // over plain http a page can be tampered with, so never near mainnet
      sign: async (tx) => { tx.partialSign(kp); return tx; },
    };
  }

  /* Reown AppKit: one modal listing every WalletConnect-compatible wallet (mobile, desktop, extensions) + QR.
   * Loaded on demand from vendor/wc/. Signing is delegated to whichever wallet the user picks. */
  let kitModule;
  function loadKit() {
    if (!kitModule) {
      kitModule = import('./vendor/wc/wc-entry.js').catch((err) => { kitModule = null; throw new Error(`Could not load the wallet module (run npm run build:web): ${err.message}`); });
    }
    return kitModule;
  }

  async function getKit() {
    const WC = await loadKit();
    return { WC, kit: WC.init(S.wcProjectId, { name: 'SolAnchor', description: 'Timestamp hashes on Solana', url: location.origin, icons: [`${location.origin}/icon.svg`] }, S.cluster) };
  }

  function setWalletFromKit(WC, kit) {
    const address = kit.getAddress && kit.getAddress();
    if (!address) throw new Error('The wallet did not share a Solana account.');
    const pk = new PublicKey(address);
    const info = kit.getWalletInfo && kit.getWalletInfo();
    S.wallet = {
      kind: 'appkit', name: (info && info.name) || 'Wallet', publicKey: pk,
      close: () => kit.disconnect(),
      sign: async (tx) => {
        await WC.useNetwork(S.cluster);
        const signed = await WC.signTransaction(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
        return Transaction.from(signed);
      },
    };
  }

  async function connectWalletConnect() {
    const { WC, kit } = await getKit();
    if (kit.getAddress && kit.getAddress()) { setWalletFromKit(WC, kit); return; }
    await new Promise((resolve, reject) => {
      let settled = false, opened = false;
      const unsubs = [];
      const finish = (fn) => { if (settled) return; settled = true; unsubs.forEach((u) => { try { u(); } catch { /* ignore */ } }); fn(); };
      unsubs.push(kit.subscribeAccount((acc) => {
        if (acc && acc.isConnected && acc.address) finish(() => { kit.close(); try { setWalletFromKit(WC, kit); resolve(); } catch (err) { reject(err); } });
      }, 'solana'));
      unsubs.push(kit.subscribeState((st) => {
        if (st.open) opened = true;
        else if (opened) setTimeout(() => finish(() => reject(new Error('Cancelled'))), 400); // closed without connecting
      }));
      kit.open();
    });
  }

  async function restoreWalletConnect() {
    if (!S.wcProjectId) return;
    try {
      if (!Object.keys(localStorage).some((k) => k.startsWith('wc@2:') || k.startsWith('@appkit'))) return;
      const { WC, kit } = await getKit();
      for (let i = 0; i < 12 && !S.wallet; i++) {
        if (kit.getAddress && kit.getAddress()) { setWalletFromKit(WC, kit); onWalletChanged(); return; }
        await sleep(400);
      }
    } catch { /* stale session; the user can reconnect */ }
  }

  function loadBurner() {
    let secret = lsGet(LS.burner, null);
    let kp;
    if (Array.isArray(secret) && secret.length === 64) kp = Keypair.fromSecretKey(Uint8Array.from(secret));
    else { kp = Keypair.generate(); lsSet(LS.burner, Array.from(kp.secretKey)); }
    S.wallet = {
      kind: 'burner', name: 'Devnet burner', publicKey: kp.publicKey, devnetOnly: true,
      sign: async (tx) => { tx.partialSign(kp); return tx; },
    };
  }

  async function disconnectWallet() {
    const w = S.wallet;
    S.wallet = null; S.balance = null;
    try {
      if (w && w.kind === 'extension' && w.provider.disconnect) await w.provider.disconnect();
      if (w && w.close) await w.close();
    } catch { /* ignore */ }
    updateWalletUI();
  }

  function openWalletModal() {
    const list = $('#walletList');
    const dlg = $('#walletModal');
    if (S.wallet) {
      list.innerHTML = `
        <div class="payload-mini"><span class="label">${esc(S.wallet.name)}</span><code class="mono" style="word-break:break-all;font-size:12.5px">${esc(S.wallet.publicKey.toBase58())}</code></div>
        <button type="button" class="wopt" id="wCopy"><i>📋</i><div>Copy address</div></button>
        ${S.wallet.kind === 'burner' ? '<button type="button" class="wopt" id="wReset"><i>♻️</i><div>New burner key<small>Discards the current devnet key</small></div></button>' : ''}
        <button type="button" class="wopt" id="wOff"><i>⏏</i><div>Disconnect</div></button>`;
      $('#wCopy').onclick = () => copyText(S.wallet.publicKey.toBase58());
      $('#wOff').onclick = () => { dlg.close(); disconnectWallet(); };
      const reset = $('#wReset');
      if (reset) reset.onclick = () => { try { localStorage.removeItem(LS.burner); } catch { /* ignore */ } loadBurner(); S.balance = null; updateWalletUI(); refreshBalance(); dlg.close(); toast('New burner key created', 'ok'); };
    } else {
      const providers = detectProviders();
      const hw = hwReady();
      const hwNote = hw ? '' : `<p class="hint hw-note">USB wallets need a secure page. Open this site over <b>https://</b> (or localhost)${window.HW ? '' : ' — the hardware module did not load'}.</p>`;
      const wcOk = !!S.wcProjectId;
      const hwHtml = `
        <div class="wsec">Mobile &amp; desktop wallets</div>
        <button type="button" class="wopt" id="wWC" ${wcOk ? '' : 'disabled'}><i>🔗</i><div>All wallets · WalletConnect<small>${wcOk ? 'Phantom, Solflare, Backpack, Trust, Coinbase… or scan a QR' : 'Add a WalletConnect project ID to enable (see Guide)'}</small></div><em>ALL</em></button>
        <div class="wsec">USB hardware wallets</div>
        <button type="button" class="wopt" id="wLedger" ${hw ? '' : 'disabled'}><i>🔌</i><div>Ledger<small>Plug in, unlock, open the Solana app</small></div><em>USB</em></button>
        <button type="button" class="wopt" id="wTrezor" ${hw ? '' : 'disabled'}><i>🛡️</i><div>Trezor<small>Model T · Safe 3 / 5 / 7 · confirm in the popup</small></div><em>USB</em></button>
        <label class="hwacct">Account # <input type="number" id="hwAccount" min="0" max="99" value="0"> <span>44'/501'/<b id="hwAcctShown">0</b>'/0'</span></label>
        ${hwNote}
        <div class="wsec">Browser wallets</div>`;
      list.innerHTML = hwHtml + providers.map((p, i) => `<button type="button" class="wopt" data-i="${i}"><i>${p.icon}</i><div>${esc(p.name)}<small>Browser extension · supports Ledger / Trezor</small></div><em>DETECTED</em></button>`).join('')
        + (providers.length ? '' : '<p class="hint" style="margin:0 0 12px">No Solana wallet extension detected. Install <a class="link" href="https://phantom.app" target="_blank" rel="noopener">Phantom</a>, <a class="link" href="https://solflare.com" target="_blank" rel="noopener">Solflare</a> or <a class="link" href="https://backpack.app" target="_blank" rel="noopener">Backpack</a> — or try the burner below.</p>')
        + `<button type="button" class="wopt" id="wBurner" ${S.cluster !== 'devnet' ? 'disabled' : ''}><i>🔥</i><div>Devnet burner wallet<small>${S.cluster === 'devnet' ? 'Generated in this browser · free test SOL' : 'Switch to Devnet to use it'}</small></div></button>
        <div class="wsec">Secret key</div>
        <details class="import"><summary>Import a private key <em>(memory only)</em></summary>
          <input id="impKey" type="password" class="mono" placeholder="base58 key  or  [12,34,…] JSON" autocomplete="off" spellcheck="false">
          <p class="hint">Accepts a Phantom-style base58 key or a <code>solana-keygen</code> JSON array. It stays in this tab's memory — never saved, never sent to the server — and is gone on reload. ${window.isSecureContext ? 'Prefer a separate low-balance hot wallet for mainnet.' : '<b>Insecure page:</b> imported keys work on devnet only. Use localhost/https for mainnet.'}</p>
          <button type="button" class="btn ghost" id="impBtn">Import &amp; connect</button>
        </details>`;
      $$('.wopt[data-i]', list).forEach((btn) => {
        btn.onclick = async () => {
          const p = providers[Number(btn.dataset.i)];
          try { await connectExtension(p.name, p.provider); dlg.close(); toast(`${p.name} connected`, 'ok'); onWalletChanged(); }
          catch (err) { toast(err && err.message ? err.message : 'Connection cancelled', 'err'); }
        };
      });
      const acct = () => Math.max(0, Math.min(99, parseInt($('#hwAccount').value, 10) || 0));
      $('#hwAccount').oninput = () => { $('#hwAcctShown').textContent = acct(); };
      const connectHw = (btn, name, fn) => {
        btn.onclick = async () => {
          const label = btn.querySelector('small');
          const original = label.textContent;
          btn.disabled = true;
          label.textContent = name === 'Ledger' ? 'Waiting for device… pick it in the browser prompt' : 'Waiting for the Trezor popup…';
          try {
            await fn(acct());
            dlg.close();
            toast(`${name} connected — ${short(S.wallet.publicKey.toBase58(), 4, 4)}`, 'ok');
            onWalletChanged();
          } catch (err) {
            toast(hwError(err) || (err && err.message) || `${name} connection failed`, 'err');
          } finally { btn.disabled = false; label.textContent = original; }
        };
      };
      if (hw) { connectHw($('#wLedger'), 'Ledger', connectLedger); connectHw($('#wTrezor'), 'Trezor', connectTrezor); }
      const wcBtn = $('#wWC');
      if (wcBtn && wcOk) {
        wcBtn.onclick = async () => {
          dlg.close();
          try { await connectWalletConnect(); toast(`${S.wallet.name} connected via WalletConnect`, 'ok'); onWalletChanged(); }
          catch (err) { if (!/cancelled/i.test((err && err.message) || '')) toast((err && err.message) || 'WalletConnect failed', 'err'); }
        };
      }
      const doImport = () => {
        const field = $('#impKey');
        try {
          importKey(field.value);
          field.value = '';
          if (S.wallet.devnetOnly && S.cluster !== 'devnet') { S.wallet = null; throw new Error('Imported keys are devnet-only on an insecure page. Switch to Devnet, or open the site via localhost/https.'); }
          dlg.close(); toast(`Key imported — ${short(S.wallet.publicKey.toBase58(), 4, 4)}`, 'ok'); onWalletChanged();
        } catch (err) { toast(err.message || 'Could not import key', 'err'); }
      };
      $('#impBtn').onclick = doImport;
      $('#impKey').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); doImport(); } };
      const burner = $('#wBurner');
      if (burner) burner.onclick = () => { loadBurner(); dlg.close(); toast('Burner wallet ready — grab some devnet SOL', 'ok'); onWalletChanged(); };
    }
    dlg.showModal();
  }

  function onWalletChanged() { S.balance = null; updateWalletUI(); refreshBalance(); }

  async function refreshBalance() {
    if (!S.wallet) return;
    const cluster = S.cluster, wallet = S.wallet;
    try {
      const lamports = await getConn().getBalance(wallet.publicKey);
      if (S.wallet === wallet && S.cluster === cluster) { S.balance = lamports; updateWalletUI(); }
    } catch { /* ignore */ }
  }

  function updateWalletUI() {
    const w = S.wallet;
    $('#walletBtn').classList.toggle('on', !!w);
    $('#walletLabel').textContent = w ? short(w.publicKey.toBase58(), 4, 4) : 'Connect wallet';
    $('#rowPayer').textContent = w ? short(w.publicKey.toBase58(), 8, 8) : 'not connected';
    $('#rowBal').textContent = S.balance === null ? '—' : `${(S.balance / LAMPORTS_PER_SOL).toFixed(4)} SOL`;
    $('#airdropRow').hidden = !(w && S.cluster === 'devnet');
    updateAnchorButton();
  }

  $('#airdropBtn').addEventListener('click', async () => {
    if (!S.wallet) return;
    const btn = $('#airdropBtn');
    btn.disabled = true;
    const c = getConn('devnet');
    try {
      toast('Requesting 1 devnet SOL…');
      const sig = await c.requestAirdrop(S.wallet.publicKey, LAMPORTS_PER_SOL);
      await waitFor(c, sig, 'confirmed', 45000);
      toast('Airdrop received 💧', 'ok');
      refreshBalance();
    } catch (err) {
      toast(`Airdrop failed (devnet faucet is rate-limited). Try faucet.solana.com. ${err.message || ''}`.trim(), 'err');
    } finally { btn.disabled = false; }
  });

  /* ---------------------------------------------------------------- inputs → payload */
  function setPayload(value, kind) {
    S.payload = value; S.payloadKind = kind;
    const box = $('#payload');
    box.hidden = !value;
    if (value) {
      const bytes = enc.encode(value).length;
      $('#payloadCode').textContent = value;
      $('#art').innerHTML = hashArt(value);
      $('#payloadBytes').innerHTML = bytes > MAX_MEMO_BYTES ? `<span class="warn">${bytes} bytes — over the ${MAX_MEMO_BYTES} byte memo limit</span>` : `${bytes} bytes`;
      $('#payloadKind').textContent = kind;
    }
    updateAnchorButton();
  }

  const payloadTooBig = () => enc.encode(S.payload).length > MAX_MEMO_BYTES;

  function refreshPayload() {
    if (S.mode === 'hash') {
      const v = $('#hashInput').value.trim();
      setPayload(v, !v ? '' : isHex(v) && v.length % 2 === 0 ? `${v.length * 4}-bit hex digest` : 'custom string');
    } else if (S.mode === 'text') {
      const v = $('#textInput').value;
      setPayload(v ? Sha256.ofText(v) : '', 'SHA-256 of your text');
    } else {
      setPayload(S.fileHash, S.fileMeta);
    }
  }

  function setMode(mode) {
    S.mode = mode;
    $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
    $$('.pane').forEach((p) => { p.hidden = p.dataset.pane !== mode; });
    refreshPayload();
  }

  $('#modeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setMode(b.dataset.mode); });
  $('#hashInput').addEventListener('input', refreshPayload);
  let textTimer;
  $('#textInput').addEventListener('input', () => { clearTimeout(textTimer); textTimer = setTimeout(refreshPayload, 120); });
  $('#copyPayload').addEventListener('click', () => copyText(S.payload));

  /* File hashing (matches the CLI: a small file that already contains a hex hash is used as-is). */
  async function hashFile(file, onProgress) {
    if (file.size <= 1024) {
      const text = (await file.text()).trim();
      if (/^[0-9a-fA-F]{16,128}$/.test(text) && text.length % 2 === 0) return { hex: text, note: 'hash read from file contents' };
    }
    return { hex: await Sha256.ofFile(file, onProgress), note: 'SHA-256 of file contents' };
  }

  const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);

  async function handleFile(file) {
    if (!file) return;
    const ring = $('#dropRing');
    $('#dropTitle').textContent = file.name;
    $('#dropSub').textContent = `${fmtSize(file.size)} · hashing…`;
    ring.classList.add('busy');
    try {
      const { hex, note } = await hashFile(file, (p) => ring.style.setProperty('--p', (p * 100).toFixed(1)));
      S.fileHash = hex;
      S.fileMeta = `${note} · ${file.name} (${fmtSize(file.size)})`;
      $('#dropSub').textContent = `${fmtSize(file.size)} · done — click to choose another file`;
      toast('File fingerprinted locally', 'ok');
    } catch (err) {
      S.fileHash = ''; S.fileMeta = '';
      $('#dropSub').textContent = `Could not read file: ${err.message}`;
    } finally { ring.classList.remove('busy'); }
    refreshPayload();
  }

  const drop = $('#drop');
  drop.addEventListener('click', () => $('#fileInput').click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#fileInput').click(); } });
  $('#fileInput').addEventListener('change', (e) => { handleFile(e.target.files[0]); e.target.value = ''; });
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', (e) => handleFile(e.dataTransfer.files[0]));
  // Dropping a file anywhere else on the page shouldn't navigate away.
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => e.preventDefault());

  /* ---------------------------------------------------------------- anchor flow */
  function updateAnchorButton() {
    const btn = $('#anchorBtn'), label = $('#anchorBtnLabel');
    if (S.busy) { btn.disabled = true; label.textContent = 'Anchoring…'; return; }
    if (!S.payload) { btn.disabled = true; label.textContent = S.mode === 'file' ? 'Choose a file to begin' : 'Enter a hash to begin'; return; }
    if (payloadTooBig()) { btn.disabled = true; label.textContent = 'Memo too long'; return; }
    btn.disabled = false;
    label.textContent = !S.wallet ? 'Connect wallet to anchor' : `Anchor on ${CLUSTERS[S.cluster].label} →`;
  }

  function stepTo(idx, failed = false) {
    $('#stepper').hidden = false;
    $$('#stepper li').forEach((li, i) => {
      li.classList.remove('active', 'done', 'fail');
      if (i < idx) li.classList.add('done');
      else if (i === idx) li.classList.add(failed ? 'fail' : 'active');
    });
  }
  const stepsDone = () => $$('#stepper li').forEach((li) => { li.classList.remove('active', 'fail'); li.classList.add('done'); });

  async function waitFor(c, sig, target, timeoutMs) {
    const rank = { processed: 1, confirmed: 2, finalized: 3 };
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const { value } = await c.getSignatureStatuses([sig]);
      const st = value[0];
      if (st) {
        if (st.err) throw new Error(`Transaction failed on-chain: ${JSON.stringify(st.err)}`);
        if (rank[st.confirmationStatus] >= rank[target]) return st;
      }
      await sleep(800);
    }
    throw new Error(`Timed out waiting for ${target}. The transaction may still land — check the explorer.`);
  }

  function confirmMainnet(memo) {
    return new Promise((resolve) => {
      const dlg = $('#mainnetModal'), ack = $('#mainnetAck'), go = $('#mainnetGo');
      $('#mainnetMemo').textContent = memo;
      ack.checked = false; go.disabled = true; dlg.returnValue = '';
      ack.onchange = () => { go.disabled = !ack.checked; };
      dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
      dlg.showModal();
    });
  }

  function friendlyError(err) {
    const msg = (err && err.message) || String(err);
    const hwMsg = hwError(err);
    if (hwMsg) return hwMsg;
    if (err && (err.code === 4001 || /reject|denied|cancel/i.test(msg))) return 'Signature request was rejected in the wallet.';
    if (/insufficient|0x1\b|attempt to debit/i.test(msg)) return 'Not enough SOL to pay the network fee. On devnet, use the airdrop button.';
    if (/blockhash/i.test(msg)) return 'The blockhash expired before the transaction landed. Please try again.';
    return msg;
  }

  async function anchor() {
    if (S.busy || !S.payload || payloadTooBig()) return;
    if (!S.wallet) { openWalletModal(); return; }
    const cluster = S.cluster;
    if (cluster === 'mainnet-beta' && !(await confirmMainnet(S.payload))) return;

    S.busy = true; updateAnchorButton();
    $('#anchorError').hidden = true;
    $('#receipt').hidden = true;
    let stage = 0;
    try {
      const c = getConn(cluster);
      const payer = S.wallet.publicKey;
      stepTo(0);
      const ix = new TransactionInstruction({ keys: [], programId: MEMO_PROGRAM, data: enc.encode(S.payload) });
      const tx = new Transaction().add(ix);
      const { blockhash, lastValidBlockHeight } = await c.getLatestBlockhash('confirmed');
      tx.recentBlockhash = blockhash;
      tx.lastValidBlockHeight = lastValidBlockHeight;
      tx.feePayer = payer;

      stage = 1; stepTo(1);
      const signed = await S.wallet.sign(tx);

      stage = 2; stepTo(2);
      const signature = await c.sendRawTransaction(signed.serialize(), { preflightCommitment: 'confirmed', maxRetries: 4 });

      stage = 3; stepTo(3);
      const status = await waitFor(c, signature, 'confirmed', 75000);
      let blockTime = null;
      for (let i = 0; i < 6 && blockTime === null; i++) {
        try { blockTime = await c.getBlockTime(status.slot); } catch { /* not yet available */ }
        if (blockTime === null) await sleep(700);
      }

      const receipt = {
        hash: S.payload, signature, cluster, slot: status.slot, blockTime,
        payer: payer.toBase58(), source: S.mode, note: S.payloadKind, createdAt: Date.now(),
      };
      addHistory(receipt);
      renderReceipt(receipt, 'confirmed');
      stepTo(4);
      confetti();
      toast('Anchored on Solana ✔', 'ok');
      refreshBalance();
      S.busy = false; updateAnchorButton();

      // Finalization takes ~13s on top; upgrade the receipt in the background.
      waitFor(c, signature, 'finalized', 90000).then(() => { stepsDone(); renderReceipt(receipt, 'finalized'); }).catch(() => {});
    } catch (err) {
      stepTo(stage, true);
      const el = $('#anchorError');
      el.textContent = friendlyError(err);
      el.hidden = false;
      S.busy = false; updateAnchorButton();
    }
  }
  $('#anchorBtn').addEventListener('click', anchor);
  $('#walletBtn').addEventListener('click', openWalletModal);

  /* ---------------------------------------------------------------- receipt */
  const ago = (sec) => {
    if (sec < 5) return 'just now';
    const units = [[86400, 'day'], [3600, 'hour'], [60, 'minute'], [1, 'second']];
    for (const [s, n] of units) if (sec >= s) { const v = Math.floor(sec / s); return `${v} ${n}${v > 1 ? 's' : ''} ago`; }
    return '';
  };
  const fmtTime = (unix) => new Date(unix * 1000).toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'medium' });
  const verifyLink = (r) => `${location.origin}${location.pathname}#/verify/${r.signature}?c=${r.cluster}&h=${encodeURIComponent(r.hash)}`;

  function kv(label, value, { copy, wide, plain, html } = {}) {
    return `<div class="${wide ? 'wide' : ''}"><div class="k">${label}</div><div class="v ${plain ? 'plain' : ''}"><span>${html || esc(value)}</span>${copy ? `<button class="link" data-copy="${esc(copy)}">copy</button>` : ''}</div></div>`;
  }

  function renderReceipt(r, level) {
    const el = $('#receipt');
    const ts = r.blockTime || Math.floor(r.createdAt / 1000);
    el.hidden = false;
    el.innerHTML = `
      <div class="cert-top">
        <div class="art">${hashArt(r.hash)}</div>
        <div>
          <span class="badge ${level === 'finalized' ? '' : 'warn'}">${level === 'finalized' ? '● Finalized' : '◌ Confirmed · finalizing…'}</span>
          <h2>Timestamp proof anchored</h2>
          <p>${esc(fmtTime(ts))} · ${esc(ago(Math.floor(Date.now() / 1000) - ts))} · ${esc(CLUSTERS[r.cluster].label)}</p>
        </div>
      </div>
      <div class="kv">
        ${kv('Hash (memo)', r.hash, { copy: r.hash, wide: true })}
        ${kv('Transaction signature', r.signature, { copy: r.signature, wide: true })}
        ${kv('Block time (UTC)', r.blockTime ? new Date(r.blockTime * 1000).toISOString() : 'pending', { plain: true })}
        ${kv('Slot', String(r.slot), { plain: true })}
        ${kv('Fee payer', r.payer, { copy: r.payer })}
        ${kv('Source', r.note || r.source, { plain: true })}
      </div>
      <div class="actions">
        <a class="btn primary" href="${esc(explorer(r.signature, r.cluster))}" target="_blank" rel="noopener">View on Solana Explorer ↗</a>
        <button class="btn" data-copy="${esc(verifyLink(r))}">${icon('link')} Copy verify link</button>
        <button class="btn" id="dlReceipt">${icon('download')} Receipt JSON</button>
      </div>`;
    $('#dlReceipt').onclick = () => downloadJson(`solanchor-${r.signature.slice(0, 8)}.json`, { ...r, explorer: explorer(r.signature, r.cluster), verify: verifyLink(r), memoProgram: MEMO_PROGRAM.toBase58() });
    if (level === 'confirmed') el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function downloadJson(name, obj) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
    a.download = name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------------------------------------------------------------- history */
  // Shared history lives on the server (web/data/anchors.json); anchors made in this
  // browser are also kept locally so nothing is lost if the server is unreachable.
  const getLocal = () => (Array.isArray(lsGet(LS.history, [])) ? lsGet(LS.history, []) : []);
  let serverAnchors = [];
  const histTime = (r) => (r.blockTime ? r.blockTime * 1000 : r.createdAt);
  function getHistory() {
    const seen = new Set(serverAnchors.map((r) => r.signature));
    return [...serverAnchors, ...getLocal().filter((r) => !seen.has(r.signature))].sort((a, b) => histTime(b) - histTime(a));
  }
  function addHistory(r) {
    lsSet(LS.history, [r, ...getLocal()].slice(0, 200)); updateHistBadge();
    // The admin's own anchors go straight into the shared history.
    if (adminKey()) saveToServer([r.signature]).catch(() => {});
  }
  function updateHistBadge() {
    requestAnimationFrame(moveInk);
  }

  async function loadServerAnchors() {
    try {
      const r = await fetch('/api/anchors', { cache: 'no-store' });
      if (r.ok) serverAnchors = (await r.json()).anchors || [];
    } catch { /* offline: local history still shows */ }
    updateHistBadge();
    if (!$('#view-history').hidden) renderHistory();
  }

  const adminKey = () => lsGet(LS.admin, '');
  async function saveToServer(signatures) {
    const r = await fetch('/api/anchors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': adminKey() },
      body: JSON.stringify({ signatures }),
    });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401) { lsSet(LS.admin, ''); updateAdminUi(); throw new Error('Admin key rejected — log in again'); }
    if (!r.ok) throw new Error(body.error || `Server error ${r.status}`);
    serverAnchors = body.anchors || serverAnchors;
    updateHistBadge(); renderHistory();
    return body;
  }

  function updateAdminUi() {
    const on = !!adminKey();
    $('#histAdd').hidden = !on;
    $('#adminBtn').innerHTML = on ? '<span class="long">Admin </span>Log out' : 'Admin';
  }
  $('#adminBtn').addEventListener('click', async () => {
    if (adminKey()) { lsSet(LS.admin, ''); updateAdminUi(); renderHistory(); toast('Logged out'); return; }
    const key = (prompt('Admin key') || '').trim();
    if (!key) return;
    const r = await fetch('/api/anchors/check', { method: 'POST', headers: { 'X-Admin-Key': key } }).catch(() => null);
    if (!r || !r.ok) { toast('Wrong admin key', 'bad'); return; }
    lsSet(LS.admin, key); updateAdminUi(); renderHistory(); toast('Admin mode on', 'ok');
  });

  function renderHistory() {
    const list = getHistory();
    const el = $('#histList');
    if (!list.length) {
      el.innerHTML = '<div class="empty"><b>No anchors yet</b>Anchor a hash and its receipt will show up here.</div>';
      return;
    }
    const onServer = new Set(serverAnchors.map((r) => r.signature));
    const admin = !!adminKey();
    el.innerHTML = list.map((r, i) => `
      <div class="hist" style="animation-delay:${Math.min(i, 10) * 40}ms">
        <div class="art">${hashArt(r.hash)}</div>
        <div class="hist-main">
          <code title="${esc(r.hash)}">${esc(r.hash)}</code>
          <div class="hist-meta">
            <span class="tag ${r.cluster === 'devnet' ? '' : 'main'}">${esc(CLUSTERS[r.cluster]?.label || r.cluster)}</span>
            <span>${esc(new Date(histTime(r)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))}</span>
            ${onServer.has(r.signature) ? '' : '<span class="local">this browser only</span>'}
          </div>
          <div class="hist-sig">tx ${esc(short(r.signature, 8, 8))}</div>
        </div>
        <div class="hist-actions">
          <a class="btn ghost" href="#/verify/${esc(r.signature)}?c=${esc(r.cluster)}&h=${encodeURIComponent(r.hash)}">${icon('check')} Verify</a>
          <a class="btn ghost" href="${esc(explorer(r.signature, r.cluster))}" target="_blank" rel="noopener">Explorer ↗</a>
          ${admin && onServer.has(r.signature) ? `<button class="btn ghost danger" data-remove="${esc(r.signature)}" aria-label="Remove">${icon('cross')}<span>Remove</span></button>` : ''}
        </div>
      </div>`).join('');
  }

  $('#histList').addEventListener('click', async (e) => {
    const sig = e.target.closest('[data-remove]')?.dataset.remove;
    if (!sig || !confirm('Remove this anchor from the shared history? The on-chain record is not affected.')) return;
    const r = await fetch(`/api/anchors/${sig}`, { method: 'DELETE', headers: { 'X-Admin-Key': adminKey() } }).catch(() => null);
    if (!r || !r.ok) { toast('Could not remove it', 'bad'); return; }
    serverAnchors = (await r.json()).anchors || [];
    lsSet(LS.history, getLocal().filter((x) => x.signature !== sig));
    updateHistBadge(); renderHistory(); toast('Removed');
  });

  $('#histAddBtn').addEventListener('click', async () => {
    const btn = $('#histAddBtn'), hint = $('#histAddHint');
    const sigs = [...new Set($('#histSigs').value.split(/[\s,]+/).filter(Boolean))];
    if (!sigs.length) { toast('Paste at least one signature'); return; }
    btn.disabled = true;
    hint.textContent = `Looking up ${sigs.length} signature${sigs.length > 1 ? 's' : ''} on-chain…`;
    try {
      const { added, skipped } = await saveToServer(sigs);
      if (added.length) toast(`Added ${added.length} anchor${added.length > 1 ? 's' : ''}`, 'ok');
      // Leave only the ones worth fixing and retrying in the box.
      $('#histSigs').value = skipped.filter((x) => x.reason !== 'already in history').map((x) => x.signature).join('\n');
      hint.textContent = skipped.length
        ? `Added ${added.length}. Skipped — ${skipped.map((x) => `${short(x.signature, 6, 4)}: ${x.reason}`).join(' · ')}`
        : `Added ${added.length}.`;
    } catch (err) {
      hint.textContent = err.message;
    } finally { btn.disabled = false; }
  });

  $('#exportHist').addEventListener('click', () => { const h = getHistory(); if (h.length) downloadJson('solanchor-history.json', h); else toast('Nothing to export yet'); });
  $('#clearHist').addEventListener('click', () => {
    if (!getLocal().length) { toast('Nothing stored only in this browser'); return; }
    if (confirm('Remove the anchors saved in this browser? The shared history and on-chain records are not affected.')) { lsSet(LS.history, []); renderHistory(); updateHistBadge(); }
  });
  updateAdminUi();
  loadServerAnchors();

  /* ---------------------------------------------------------------- verify */
  function memoFromTx(tx) {
    const ixs = [...tx.transaction.message.instructions, ...((tx.meta && tx.meta.innerInstructions) || []).flatMap((i) => i.instructions)];
    for (const ix of ixs) {
      const isMemo = ix.program === 'spl-memo' || (ix.programId && ix.programId.toBase58() === MEMO_PROGRAM.toBase58());
      if (isMemo && typeof ix.parsed === 'string') return ix.parsed;
    }
    for (const line of (tx.meta && tx.meta.logMessages) || []) {
      const m = line.match(/Program log: Memo \(len \d+\): "(.*)"/);
      if (m) return m[1];
    }
    return null;
  }

  // Other tools often write the digest as 0x…; treat that the same as the bare hex.
  const normalize = (s) => { const t = s.trim().replace(/^0x(?=[0-9a-f]+$)/i, ''); return isHex(t) ? t.toLowerCase() : t; };
  function diffHtml(a, b) {
    let out = '';
    for (let i = 0; i < Math.max(a.length, b.length); i++) out += a[i] === b[i] ? esc(a[i] ?? '') : `<span class="x">${esc(a[i] ?? '∅')}</span>`;
    return out;
  }

  function updateExpectHint(text) {
    $('#expectHint').textContent = text || '';
  }
  $('#expectFileBtn').addEventListener('click', () => $('#expectFile').click());
  $('#expectFile').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    updateExpectHint(`Hashing ${file.name}…`);
    try {
      const { hex, note } = await hashFile(file, (p) => updateExpectHint(`Hashing ${file.name}… ${Math.round(p * 100)}%`));
      $('#expectInput').value = hex;
      updateExpectHint(`${note} · ${file.name} (${fmtSize(file.size)})`);
    } catch (err) { updateExpectHint(`Could not read file: ${err.message}`); }
  });

  async function runVerify() {
    const sig = $('#sigInput').value.trim();
    const expected = $('#expectInput').value;
    const out = $('#verifyResult');
    out.hidden = false; out.classList.remove('bad');
    if (!/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(sig)) {
      out.classList.add('bad');
      out.innerHTML = '<div class="empty"><b>That does not look like a signature</b>A Solana transaction signature is ~88 base58 characters.</div>';
      return;
    }
    out.innerHTML = '<div class="empty"><b>Looking it up…</b>Asking the cluster for the confirmed transaction.</div>';
    $('#verifyBtn').disabled = true;
    try {
      let cluster = S.cluster, switched = false;
      const opts = { commitment: 'confirmed', maxSupportedTransactionVersion: 0 };
      let tx = await getConn(cluster).getParsedTransaction(sig, opts);
      if (!tx) {
        const other = cluster === 'devnet' ? 'mainnet-beta' : 'devnet';
        // A network error here must not be reported as "not found".
        const alt = await getConn(other).getParsedTransaction(sig, opts);
        if (alt) { tx = alt; cluster = other; switched = true; }
      }
      if (!tx) {
        out.classList.add('bad');
        out.innerHTML = `<div class="empty"><b>Transaction not found</b>Not on ${esc(CLUSTERS[S.cluster].label)} or the other network. Very fresh transactions can take a few seconds to appear.</div>`;
        return;
      }
      if (switched) { setCluster(cluster); toast(`Found on ${CLUSTERS[cluster].label} — switched network`, 'ok'); }

      const statusRes = await getConn(cluster).getSignatureStatuses([sig], { searchTransactionHistory: true }).catch(() => null);
      const level = (statusRes && statusRes.value[0] && statusRes.value[0].confirmationStatus) || 'confirmed';
      const memo = memoFromTx(tx);
      const failed = !!(tx.meta && tx.meta.err);
      const payer = tx.transaction.message.accountKeys[0].pubkey.toBase58();
      const fee = tx.meta ? tx.meta.fee : 0;

      let match = '';
      const exp = expected.trim();
      if (memo === null) match = `<div class="match na"><span class="big-ic na">${icon('question')}</span><div>No memo in this transaction<small>This transaction does not carry an SPL Memo, so it is not an anchor.</small></div></div>`;
      else if (exp) {
        const ok = normalize(memo) === normalize(exp);
        match = ok
          ? `<div class="match ok"><span class="big-ic ok">${icon('tick')}</span><div>Hash matches the on-chain memo<small>The value you provided is exactly what was anchored${tx.blockTime ? ` — it existed by ${esc(new Date(tx.blockTime * 1000).toUTCString())}` : ''}.</small></div></div>`
          : `<div class="match no"><span class="big-ic no">${icon('cross')}</span><div>Mismatch<small>The hash you provided is different from what was anchored.</small><div class="diff" style="margin-top:8px">on-chain: ${diffHtml(memo, exp)}<br>provided: ${diffHtml(exp, memo)}</div></div></div>`;
        if (!ok) out.classList.add('bad');
      }
      if (failed) out.classList.add('bad');

      const ts = tx.blockTime;
      out.innerHTML = `
        ${match}
        <div class="cert-top">
          <div class="art">${memo ? hashArt(memo) : ''}</div>
          <div>
            <span class="badge ${failed ? 'bad' : level === 'finalized' ? '' : 'warn'}">${failed ? '✕ Failed on-chain' : level === 'finalized' ? '● Finalized' : '◌ Confirmed'}</span>
            <h2>${ts ? esc(fmtTime(ts)) : 'Timestamp unavailable'}</h2>
            <p>${ts ? `${esc(ago(Math.floor(Date.now() / 1000) - ts))} · ${esc(new Date(ts * 1000).toISOString())} · ` : ''}${esc(CLUSTERS[cluster].label)}</p>
          </div>
        </div>
        <div class="kv">
          ${kv('Memo (anchored data)', memo === null ? '(not found)' : memo, { copy: memo || '', wide: true })}
          ${kv('Signature', sig, { copy: sig, wide: true })}
          ${kv('Slot', String(tx.slot), { plain: true })}
          ${kv('Network fee', `${(fee / LAMPORTS_PER_SOL).toFixed(9)} SOL`, { plain: true })}
          ${kv('Fee payer', payer, { copy: payer, wide: true })}
        </div>
        <div class="actions"><a class="btn primary" href="${esc(explorer(sig, cluster))}" target="_blank" rel="noopener">View on Solana Explorer ↗</a>
        <button class="btn" data-copy="${esc(`${location.origin}${location.pathname}#/verify/${sig}?c=${cluster}${memo ? `&h=${encodeURIComponent(memo)}` : ''}`)}">${icon('link')} Copy verify link</button></div>`;
      if (match.includes('match ok')) confetti();
      out.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (err) {
      out.classList.add('bad');
      out.innerHTML = `<div class="empty"><b>Lookup failed</b>${esc(err.message || String(err))}</div>`;
    } finally { $('#verifyBtn').disabled = false; }
  }
  $('#verifyBtn').addEventListener('click', () => {
    const sig = $('#sigInput').value.trim();
    const h = $('#expectInput').value.trim();
    // Keep the URL shareable, then let the router run the check.
    const target = `#/verify/${sig}?c=${S.cluster}${h ? `&h=${encodeURIComponent(h)}` : ''}`;
    if (sig && location.hash !== target) location.hash = target; else runVerify();
  });
  $('#sigInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#verifyBtn').click(); });

  /* ---------------------------------------------------------------- command palette */
  const palette = { items: [], active: 0 };
  // Line icons rather than emoji: emoji fall back to tofu on systems without an
  // emoji font, and these match the stroke style used in the nav.
  const ICONS = {
    anchor: 'M12 2.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5M12 7.5V21M8 11h8M4.5 13.5A7.5 7.5 0 0 0 12 21a7.5 7.5 0 0 0 7.5-7.5M3 14l1.5-1.5L6 14M18 14l1.5-1.5L21 14',
    check: 'M12 3 4 6v6c0 5 3.4 8 8 9 4.6-1 8-4 8-9V6zM9 12l2 2 4-4',
    clock: 'M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2',
    book: 'M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zm0 14a2 2 0 0 1 2-2h13',
    swap: 'M7 4 3 8l4 4M3 8h14M17 20l4-4-4-4M21 16H7',
    plug: 'M9 3v6M15 3v6M6 9h12v3a6 6 0 0 1-12 0zM12 18v3',
    power: 'M12 3v9M6.6 6.6a9 9 0 1 0 10.8 0',
    drop: 'M12 3s6 6.3 6 10a6 6 0 0 1-12 0c0-3.7 6-10 6-10',
    download: 'M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 19h16',
    copy: 'M9 9h10v12H9zM5 15H3V3h12v2',
    tick: 'M20 6 9 17l-5-5',
    cross: 'M18 6 6 18M6 6l12 12',
    question: 'M9.2 9a3 3 0 1 1 4 2.8c-.8.3-1.2 1-1.2 1.9v.3M12 17.5h.01',
    link: 'M10 13a5 5 0 0 0 7.5.5l2-2A5 5 0 0 0 12.5 4.5l-1 1M14 11a5 5 0 0 0-7.5-.5l-2 2A5 5 0 0 0 11.5 19.5l1-1',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24"><path d="${ICONS[name] || ICONS.anchor}"/></svg>`;
  const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

  function paletteActions(query) {
    const q = query.trim();
    const acts = [];
    const go = (view, label, hint, icon) => acts.push({ label, hint, icon, run: () => { location.hash = `#/${view}`; } });

    if (SIG_RE.test(q)) {
      acts.push({
        label: 'Verify this signature', hint: short(q, 10, 8), icon: 'check', primary: true,
        run: () => { location.hash = `#/verify/${q}?c=${S.cluster}`; },
      });
    }
    go('anchor', 'Anchor a hash', 'Write a new timestamp proof', 'anchor');
    go('verify', 'Verify an anchor', 'Look up a transaction', 'check');
    go('history', 'Anchors', `${getHistory().length} in history`, 'clock');
    go('guide', 'How it works', 'Hashing, anchoring, proving', 'book');

    const other = S.cluster === 'devnet' ? 'mainnet-beta' : 'devnet';
    acts.push({ label: `Switch to ${CLUSTERS[other].label}`, hint: other === 'devnet' ? 'Free test network' : 'Real SOL, permanent', icon: 'swap', run: () => setCluster(other) });

    if (S.wallet) acts.push({ label: 'Disconnect wallet', hint: S.wallet.name, icon: 'power', run: disconnectWallet });
    else acts.push({ label: 'Connect wallet', hint: 'Ledger, Trezor, extension or burner', icon: 'plug', run: openWalletModal });

    if (S.cluster === 'devnet' && S.wallet) acts.push({ label: 'Airdrop 1 devnet SOL', hint: 'Free test funds', icon: 'drop', run: () => $('#airdropBtn').click() });
    if (getHistory().length) {
      acts.push({ label: 'Export your anchors', hint: 'Download receipts as JSON', icon: 'download', run: () => $('#exportHist').click() });
    }
    acts.push({ label: 'Copy memo program ID', hint: MEMO_PROGRAM.toBase58(), icon: 'copy', run: () => copyText(MEMO_PROGRAM.toBase58()) });
    return acts;
  }

  // Substring first, then a loose subsequence match so "vfy" still finds "Verify".
  function score(text, q) {
    const hay = text.toLowerCase();
    const idx = hay.indexOf(q);
    if (idx >= 0) return 1000 - idx;
    let i = 0;
    for (const ch of hay) if (ch === q[i]) i++;
    return i === q.length ? 100 - hay.length / 10 : -1;
  }

  function renderPalette() {
    const q = $('#paletteInput').value.trim().toLowerCase();
    let items = paletteActions($('#paletteInput').value);
    if (q && !SIG_RE.test($('#paletteInput').value.trim())) {
      items = items
        .map((a) => ({ a, s: Math.max(score(a.label, q), score(a.hint || '', q) - 200) }))
        .filter((x) => x.s > -1)
        .sort((x, y) => y.s - x.s)
        .map((x) => x.a);
    }
    palette.items = items;
    palette.active = 0;
    $('#paletteList').innerHTML = items.length
      ? items.map((a, i) => `<button class="pitem${i === 0 ? ' on' : ''}" data-i="${i}">
          <i>${icon(a.icon)}</i>
          <span><b>${esc(a.label)}</b>${a.hint ? `<small>${esc(a.hint)}</small>` : ''}</span>
          ${a.primary ? '<em>enter</em>' : ''}
        </button>`).join('')
      : `<div class="empty"><b>Nothing matches</b>Try “verify”, “mainnet” or paste a signature.</div>`;
  }

  function movePalette(step) {
    if (!palette.items.length) return;
    palette.active = (palette.active + step + palette.items.length) % palette.items.length;
    $$('#paletteList .pitem').forEach((el, i) => el.classList.toggle('on', i === palette.active));
    $$('#paletteList .pitem')[palette.active].scrollIntoView({ block: 'nearest' });
  }

  function runPalette(i = palette.active) {
    const action = palette.items[i];
    if (!action) return;
    $('#palette').close();
    action.run();
  }

  function openPalette() {
    const dlg = $('#palette');
    if (dlg.open) return;
    $('#paletteInput').value = '';
    renderPalette();
    dlg.showModal();
    $('#paletteInput').focus();
  }

  $('#paletteBtn').addEventListener('click', openPalette);
  $('#paletteInput').addEventListener('input', renderPalette);
  $('#paletteList').addEventListener('click', (e) => {
    const item = e.target.closest('.pitem');
    if (item) runPalette(Number(item.dataset.i));
  });
  $('#palette').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  $('#palette').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); movePalette(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); movePalette(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(); }
  });
  addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  });

  /* ---------------------------------------------------------------- boot */
  $('#clusterSwitch').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && b.dataset.cluster !== S.cluster) setCluster(b.dataset.cluster);
  });
  addEventListener('hashchange', route);
  addEventListener('resize', moveInk);
  document.fonts && document.fonts.ready.then(moveInk);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pollStats(); });
  $('#mainnetModal').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });

  fetch('/api/config').then((r) => r.json()).then((c) => { S.wcProjectId = c.walletConnectProjectId || ''; restoreWalletConnect(); }).catch(() => {});
  Ambient.start();
  if (!/Mac|iPhone|iPad/.test(navigator.platform || '')) $('#kbdKey').textContent = 'Ctrl K';
  setCluster(S.cluster);
  updateHistBadge();
  setMode('hash');
  route();
  setInterval(() => { if (!document.hidden) pollStats(); }, 6000);
  setInterval(() => { if (!document.hidden) refreshBalance(); }, 30000);
})();
