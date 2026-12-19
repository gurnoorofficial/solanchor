/* SolAnchor — ambient presentation layer: hash rain, background lattice, scroll reveals,
 * pointer tilt, magnetic buttons and animated counters.
 * Pure decoration: it holds no app state and never touches the chain. */
(() => {
  'use strict';

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (sel, root = document) => root.querySelector(sel);

  /* ---------------------------------------------------------------- proof lattice
   * Nodes drift across three depth planes; near-enough pairs are linked, and a
   * link occasionally carries a pulse — a hash finding its way into a block. */
  function startLattice() {
    const cv = $('#bg');
    if (!cv) return;
    const ctx = cv.getContext('2d', { alpha: true });
    let w = 0, h = 0, dpr = 1, nodes = [], pulses = [];
    const pointer = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5 };

    // Depth planes: [parallax factor, radius, speed, alpha]
    const PLANES = [
      { depth: 0.25, r: 1.1, speed: 0.10, alpha: 0.35 },
      { depth: 0.55, r: 1.7, speed: 0.17, alpha: 0.6 },
      { depth: 1.00, r: 2.5, speed: 0.26, alpha: 0.95 },
    ];

    const hues = () => (document.body.classList.contains('mainnet')
      ? [352, 22, 44]      // mainnet: red → amber
      : [268, 226, 154]);  // devnet: Solana purple → blue → green

    function build() {
      const area = w * h;
      const total = Math.max(26, Math.min(130, Math.round(area / 15000)));
      nodes = [];
      for (let i = 0; i < total; i++) {
        const plane = PLANES[i % PLANES.length];
        nodes.push({
          x: Math.random() * w,
          y: Math.random() * h,
          vx: (Math.random() - 0.5) * plane.speed,
          vy: (Math.random() - 0.5) * plane.speed,
          plane,
          hue: i % 3,
          phase: Math.random() * Math.PI * 2,
        });
      }
      pulses = [];
    }

    function resize() {
      dpr = Math.min(devicePixelRatio || 1, 2);
      w = innerWidth; h = innerHeight;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`; cv.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      build();
    }

    // Link distance scales with viewport so phones don't turn into a solid web.
    const linkDist = () => Math.min(180, Math.max(110, Math.hypot(w, h) / 11));

    function step(dt) {
      const max = linkDist();
      for (const n of nodes) {
        n.x += n.vx * dt; n.y += n.vy * dt; n.phase += 0.0012 * dt;
        if (n.x < -40) n.x = w + 40; else if (n.x > w + 40) n.x = -40;
        if (n.y < -40) n.y = h + 40; else if (n.y > h + 40) n.y = -40;
      }
      // Occasionally send a pulse down one link.
      if (pulses.length < 7 && Math.random() < 0.02 * dt) {
        const a = nodes[(Math.random() * nodes.length) | 0];
        const near = nodes.filter((b) => b !== a && Math.hypot(b.x - a.x, b.y - a.y) < max);
        if (near.length) pulses.push({ a, b: near[(Math.random() * near.length) | 0], t: 0, hue: a.hue });
      }
      for (const p of pulses) p.t += 0.0016 * dt;
      pulses = pulses.filter((p) => p.t < 1);
    }

    function draw() {
      const H = hues();
      const px = (pointer.x - 0.5), py = (pointer.y - 0.5);
      ctx.clearRect(0, 0, w, h);
      const max = linkDist();

      // Links first, so nodes sit on top of them.
      ctx.lineWidth = 0.7;
      for (let i = 0; i < nodes.length; i++) {
        const a = nodes[i];
        const ax = a.x - px * 34 * a.plane.depth, ay = a.y - py * 34 * a.plane.depth;
        for (let j = i + 1; j < nodes.length; j++) {
          const b = nodes[j];
          const bx = b.x - px * 34 * b.plane.depth, by = b.y - py * 34 * b.plane.depth;
          const d = Math.hypot(bx - ax, by - ay);
          if (d > max) continue;
          const fade = (1 - d / max) * 0.5 * Math.min(a.plane.alpha, b.plane.alpha);
          ctx.strokeStyle = `hsla(${H[a.hue]}, 90%, 66%, ${fade.toFixed(3)})`;
          ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
        }
      }

      for (const n of nodes) {
        const x = n.x - px * 34 * n.plane.depth, y = n.y - py * 34 * n.plane.depth;
        const twinkle = 0.72 + Math.sin(n.phase) * 0.28;
        const r = n.plane.r * twinkle;
        ctx.fillStyle = `hsla(${H[n.hue]}, 92%, 70%, ${(n.plane.alpha * twinkle * 0.85).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
        if (n.plane.depth === 1) {          // glow only on the front plane
          ctx.fillStyle = `hsla(${H[n.hue]}, 92%, 70%, ${(0.1 * twinkle).toFixed(3)})`;
          ctx.beginPath(); ctx.arc(x, y, r * 4, 0, Math.PI * 2); ctx.fill();
        }
      }

      for (const p of pulses) {
        const e = p.t < 0.5 ? 2 * p.t * p.t : 1 - (-2 * p.t + 2) ** 2 / 2;   // ease in-out
        const ax = p.a.x - px * 34 * p.a.plane.depth, ay = p.a.y - py * 34 * p.a.plane.depth;
        const bx = p.b.x - px * 34 * p.b.plane.depth, by = p.b.y - py * 34 * p.b.plane.depth;
        const x = ax + (bx - ax) * e, y = ay + (by - ay) * e;
        const alpha = Math.sin(p.t * Math.PI);
        const g = ctx.createRadialGradient(x, y, 0, x, y, 16);
        g.addColorStop(0, `hsla(${H[p.hue]}, 100%, 78%, ${(alpha * 0.9).toFixed(3)})`);
        g.addColorStop(1, `hsla(${H[p.hue]}, 100%, 78%, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, 16, 0, Math.PI * 2); ctx.fill();
      }
    }

    resize();
    addEventListener('resize', resize);
    addEventListener('pointermove', (e) => { pointer.tx = e.clientX / innerWidth; pointer.ty = e.clientY / innerHeight; }, { passive: true });

    if (reduceMotion) { step(16); draw(); return; }

    let last = performance.now();
    (function frame(t) {
      requestAnimationFrame(frame);
      const dt = Math.min(t - last, 48); last = t;
      if (document.hidden) return;
      pointer.x += (pointer.tx - pointer.x) * 0.05;
      pointer.y += (pointer.ty - pointer.y) * 0.05;
      step(dt);
      draw();
    })(last);
  }

  /* ---------------------------------------------------------------- hash rain
   * Columns of hex digits falling behind the lattice — raw hashes on their way
   * into blocks. The canvas stays transparent: old glyphs are faded out with
   * destination-out instead of painting over them with a solid colour. */
  function startRain() {
    const cv = $('#rain');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const GLYPHS = '0123456789abcdef';
    let w = 0, h = 0, size = 16, cols = [];

    function resize() {
      const dpr = Math.min(devicePixelRatio || 1, 2);
      w = innerWidth; h = innerHeight;
      size = w < 620 ? 13 : 16;
      cv.width = w * dpr; cv.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = `500 ${size}px 'JetBrains Mono', ui-monospace, monospace`;
      ctx.textAlign = 'center';
      const n = Math.ceil(w / (size * 1.25));
      cols = Array.from({ length: n }, (_, i) => ({
        x: (i + 0.5) * size * 1.25,
        y: (Math.random() * 2 - 1) * h / size,   // some columns start mid-screen so it is never empty on load
        speed: 0.18 + Math.random() * 0.32,
        purple: Math.random() < 0.45,
      }));
    }

    function draw() {
      const mainnet = document.body.classList.contains('mainnet');
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0, 0, 0, .09)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'source-over';
      for (const c of cols) {
        const prev = Math.floor(c.y);
        c.y += c.speed;
        const row = Math.floor(c.y);
        if (row === prev) continue;          // only draw when the column steps a cell
        const ch = GLYPHS[(Math.random() * 16) | 0];
        const y = row * size;
        // Trail glyph one cell up in the column colour, bright head below it.
        ctx.fillStyle = mainnet ? (c.purple ? '#ff5470' : '#ffb347') : (c.purple ? '#9945ff' : '#19fb9b');
        ctx.globalAlpha = 0.55;
        ctx.fillText(GLYPHS[(Math.random() * 16) | 0], c.x, y - size);
        ctx.fillStyle = mainnet ? '#ffe3c2' : '#d9fff0';
        ctx.globalAlpha = 0.9;
        ctx.fillText(ch, c.x, y);
        ctx.globalAlpha = 1;
        if (y > h && Math.random() > 0.975) { c.y = Math.random() * -20; c.speed = 0.18 + Math.random() * 0.32; }
      }
    }

    resize();
    addEventListener('resize', resize);
    if (reduceMotion) return;
    let last = 0;
    (function frame(t) {
      requestAnimationFrame(frame);
      if (document.hidden || t - last < 33) return;   // ~30fps is plenty for rain
      last = t;
      draw();
    })(0);
  }

  /* ---------------------------------------------------------------- scroll reveal */
  function startReveals() {
    const targets = document.querySelectorAll('.card, .stat, .hero > *');
    if (reduceMotion || !('IntersectionObserver' in window)) {
      targets.forEach((el) => el.classList.add('seen'));
      return;
    }
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('seen');
        io.unobserve(e.target);
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    targets.forEach((el) => { el.classList.add('reveal'); io.observe(el); });
  }

  /* ---------------------------------------------------------------- pointer tilt
   * Cards lean a degree or two toward the cursor. The existing spotlight in
   * app.js writes --mx/--my on the same elements; these are separate vars. */
  function startTilt() {
    if (reduceMotion || matchMedia('(pointer: coarse)').matches) return;
    document.addEventListener('pointermove', (e) => {
      const card = e.target.closest('.card');
      if (!card || card.dataset.noTilt) return;
      const r = card.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5;
      const ny = (e.clientY - r.top) / r.height - 0.5;
      card.style.setProperty('--ry', `${(nx * 3.2).toFixed(2)}deg`);
      card.style.setProperty('--rx', `${(-ny * 3.2).toFixed(2)}deg`);
      card.classList.add('tilting');
    }, { passive: true });
    document.addEventListener('pointerout', (e) => {
      const card = e.target.closest('.card');
      if (card && !card.contains(e.relatedTarget)) {
        card.classList.remove('tilting');
        card.style.removeProperty('--rx'); card.style.removeProperty('--ry');
      }
    }, { passive: true });
  }

  /* ---------------------------------------------------------------- magnetic buttons */
  function startMagnets() {
    if (reduceMotion || matchMedia('(pointer: coarse)').matches) return;
    document.addEventListener('pointermove', (e) => {
      const btn = e.target.closest('.btn.primary');
      if (!btn || btn.disabled) return;
      const r = btn.getBoundingClientRect();
      btn.style.setProperty('--tx', `${(((e.clientX - r.left) / r.width - 0.5) * 7).toFixed(2)}px`);
      btn.style.setProperty('--ty', `${(((e.clientY - r.top) / r.height - 0.5) * 5).toFixed(2)}px`);
    }, { passive: true });
    document.addEventListener('pointerout', (e) => {
      const btn = e.target.closest('.btn.primary');
      if (btn && !btn.contains(e.relatedTarget)) { btn.style.removeProperty('--tx'); btn.style.removeProperty('--ty'); }
    }, { passive: true });
  }

  /* ---------------------------------------------------------------- counters
   * Rolls a number from its previous value so the telemetry strip ticks
   * instead of snapping. Non-numeric values are just written through. */
  const counters = new WeakMap();
  function count(el, value, format = (v) => Math.round(v).toLocaleString()) {
    if (!Number.isFinite(value)) { counters.delete(el); return; }   // caller writes the placeholder itself
    const from = counters.get(el);
    counters.set(el, value);
    if (reduceMotion || !Number.isFinite(from) || from === value || Math.abs(value - from) > 1e12) {
      el.textContent = format(value);
      return;
    }
    const start = performance.now(), dur = 620;
    (function frame(t) {
      const p = Math.min((t - start) / dur, 1);
      const e = 1 - (1 - p) ** 3;
      el.textContent = format(from + (value - from) * e);
      if (p < 1 && counters.get(el) === value) requestAnimationFrame(frame);
    })(start);
  }

  /* ---------------------------------------------------------------- scroll progress */
  function startProgress() {
    const bar = $('#scrollBar');
    if (!bar) return;
    const update = () => {
      const max = document.documentElement.scrollHeight - innerHeight;
      bar.style.transform = `scaleX(${max > 0 ? Math.min(scrollY / max, 1) : 0})`;
    };
    addEventListener('scroll', update, { passive: true });
    addEventListener('resize', update);
    update();
  }

  window.Ambient = {
    count,
    start() {
      startRain();
      startLattice();
      startReveals();
      startTilt();
      startMagnets();
      startProgress();
    },
  };
})();
