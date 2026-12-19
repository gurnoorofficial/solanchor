/* SolAnchor — Guide "scrollytelling": a sticky 3D scene driven by scroll position.
 * A file is scanned, bursts into its 64-char SHA-256 fingerprint, the fingerprint
 * condenses into a block that docks onto a chain, and the block gets sealed.
 * Pure DOM + CSS 3D transforms, updated in requestAnimationFrame only while visible. */
(() => {
  const root = document.getElementById('gx');
  if (!root) return;
  const $ = (s) => root.querySelector(s);
  const stage = $('.gx-stage');
  const world = $('.gx-world');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
  const seg = (p, a, b) => clamp((p - a) / (b - a));
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const lerp = (a, b, t) => a + (b - a) * t;

  /* ---- build the fingerprint characters (a demo digest; stable per page load) ---- */
  const HEX = '0123456789abcdef';
  const digest = Array.from({ length: 64 }, () => HEX[(Math.random() * 16) | 0]).join('');
  const hexWrap = $('.gx-hex');
  const rnd = (a, b) => a + Math.random() * (b - a);
  const chars = [...digest].map((ch, i) => {
    const el = document.createElement('span');
    el.textContent = ch;
    hexWrap.append(el);
    const row = Math.floor(i / 16), col = i % 16;
    return {
      el,
      from: [rnd(-90, 90), rnd(-120, 120), 0],
      cloud: [rnd(-340, 340), rnd(-230, 230), rnd(-420, 320)],
      spin: [rnd(-360, 360), rnd(-360, 360)],
      grid: [(col - 7.5) * 19, (row - 1.5) * 30, 0],
      delay: Math.random() * 0.35,
    };
  });
  $('.gx-cube.new .f.front b').textContent = `${digest.slice(0, 6)}…${digest.slice(-4)}`;

  /* ---- chain: four confirmed blocks and one empty slot at the end ---- */
  const chain = [...root.querySelectorAll('.gx-chain .gx-cube')];
  const SPACING = 170;
  chain.forEach((c, i) => { const b = c.querySelector('.front b'); if (b && !c.classList.contains('slot')) b.textContent = `#${(501757340 + i * 3).toLocaleString('en-US')}`; });

  // Stacked layout (scene on top, caption below) on phones and portrait tablets; keep in sync with guide-3d.css.
  const STACKED = matchMedia('(max-width: 759px), (orientation: portrait) and (max-width: 1100px)');
  let W = 0, H = 0, navH = 0, mobile = false;
  function measure() {
    const nav = document.querySelector('.nav');
    navH = nav ? Math.max(0, nav.getBoundingClientRect().bottom) : 0;
    // Start the scene underneath the nav, so the very first screen is already the
    // framed scene rather than a scene hanging off the bottom of the viewport.
    if (nav && root.offsetParent) {
      const rest = nav.offsetHeight + parseFloat(getComputedStyle(nav).marginTop || '0');
      root.style.marginTop = `${-rest}px`;
    }
    W = stage.clientWidth; H = stage.clientHeight;
    mobile = STACKED.matches;
    const caps = [...root.querySelectorAll('.gx-cap')];
    const capH = mobile ? Math.max(...caps.map((c) => c.offsetHeight)) : 0;
    stage.style.setProperty('--caph', `${capH}px`);
    const areaW = mobile ? W : W * 0.62;
    const areaH = H - navH - (mobile ? capH + 56 : 0);
    const u = clamp(Math.min(areaW / 900, areaH / (mobile ? 560 : 640)), 0.34, mobile ? 1.35 : 1.05);
    stage.style.setProperty('--navh', `${navH}px`);
    stage.style.setProperty('--u', u.toFixed(3));
  }

  const slotText = () => {
    const t = (document.getElementById('stSlot') || {}).textContent || '';
    return /\d/.test(t) ? t : '501,757,348';
  };

  let lastP = -1, ticking = false;
  function progress() {
    if (reduce) return 0.8;
    const r = root.getBoundingClientRect();
    return clamp(-r.top / Math.max(1, r.height - innerHeight));
  }

  function render() {
    ticking = false;
    const p = progress();
    if (Math.abs(p - lastP) < 0.0004) return;
    lastP = p;
    root.style.setProperty('--p', p.toFixed(4));

    /* camera: slow drift → tilt down onto the chain → orbit → settle */
    const orbit = ease(seg(p, 0.66, 0.9));
    const rotY = lerp(-14, 10, seg(p, 0, 0.3)) + lerp(0, -38, ease(seg(p, 0.46, 0.62))) + lerp(0, 58, orbit) - lerp(0, 30, ease(seg(p, 0.9, 1)));
    const rotX = lerp(6, 0, seg(p, 0, 0.3)) + lerp(0, 16, ease(seg(p, 0.46, 0.62))) - lerp(0, 10, ease(seg(p, 0.88, 1)));
    const zoom = lerp(0, -140, ease(seg(p, 0.46, 0.6))) + lerp(0, 60, orbit) - lerp(0, 120, ease(seg(p, 0.9, 1)));
    world.style.transform = `translateZ(${zoom}px) rotateX(${rotX}deg) rotateY(${rotY}deg)`;

    /* document: float in, get scanned, dissolve */
    const docIn = 0.35 + 0.65 * ease(seg(p, 0, 0.1));
    const docOut = ease(seg(p, 0.26, 0.36));
    const doc = $('.gx-doc');
    doc.style.opacity = (docIn * (1 - docOut)).toFixed(3);
    doc.style.transform = `translate3d(-50%,-50%,${lerp(-300, 0, docIn) + docOut * 120}px) rotateY(${lerp(-30, 0, docIn) + docOut * 25}deg) scale(${1 - docOut * 0.25})`;
    const scan = seg(p, 0.14, 0.3);
    $('.gx-beam').style.opacity = scan > 0 && scan < 1 ? '1' : '0';
    $('.gx-beam').style.top = `${scan * 100}%`;

    /* characters: out of the file → free-floating cloud → the digest grid → into the block */
    const collapse = ease(seg(p, 0.46, 0.53));
    for (const c of chars) {
      const a = ease(seg(p, 0.24 + c.delay * 0.12, 0.36 + c.delay * 0.08));
      const b = ease(seg(p, 0.36 + c.delay * 0.05, 0.45));
      let x = lerp(lerp(c.from[0], c.cloud[0], a), c.grid[0], b);
      let y = lerp(lerp(c.from[1], c.cloud[1], a), c.grid[1], b);
      let z = lerp(lerp(c.from[2], c.cloud[2], a), c.grid[2], b);
      x = lerp(x, 0, collapse); y = lerp(y, 0, collapse); z = lerp(z, 0, collapse);
      const spin = 1 - b;
      const op = seg(p, 0.23, 0.27) * (1 - seg(p, 0.5, 0.53));
      c.el.style.opacity = op.toFixed(3);
      c.el.style.transform = `translate3d(${x}px,${y}px,${z}px) rotateX(${c.spin[0] * spin * a}deg) rotateY(${c.spin[1] * spin * a}deg) scale(${1 - collapse * 0.7})`;
    }
    $('.gx-hexlabel').style.opacity = (seg(p, 0.41, 0.44) * (1 - seg(p, 0.46, 0.49))).toFixed(3);

    /* chain slides in from the depth; after docking it advances one block */
    const chainIn = ease(seg(p, 0.44, 0.56));
    const advance = ease(seg(p, 0.74, 0.8));
    chain.forEach((cube, i) => {
      const x = (i - 2) * SPACING - advance * SPACING;
      const fadeOld = i === 0 ? 1 - advance : 1;
      cube.style.setProperty('--o', (chainIn * fadeOld).toFixed(3));
      cube.style.transform = `translate3d(${x}px, 70px, ${lerp(-900 - i * 120, -140, chainIn)}px) rotateX(-20deg) rotateY(${lerp(-60, 38, chainIn)}deg)`;
    });
    $('.gx-links').style.opacity = chainIn.toFixed(3);
    $('.gx-links').style.transform = `translate3d(${-advance * SPACING}px, 70px, -140px)`;

    /* the new block: forms from the digest, spins, flies into the empty slot */
    const born = ease(seg(p, 0.5, 0.56));
    const fly = ease(seg(p, 0.58, 0.72));
    const cube = $('.gx-cube.new');
    const slotX = 2 * SPACING - advance * SPACING;
    cube.style.setProperty('--o', born.toFixed(3));
    cube.style.transform = `translate3d(${lerp(0, slotX, fly)}px, ${lerp(0, 70, fly) - Math.sin(fly * Math.PI) * 120}px, ${lerp(80, -140, fly)}px) rotateX(${(1 - fly) * 360 * born * 0.6 - 20 * fly}deg) rotateY(${(1 - fly) * 540 * born + 38 * fly}deg) scale(${lerp(0.2, 1, born) + Math.sin(fly * Math.PI) * 0.25})`;
    root.classList.toggle('docked', p >= 0.72);

    /* seal + timestamp around the docked block */
    const seal = ease(seg(p, 0.76, 0.84));
    const sealEl = $('.gx-seal');
    sealEl.style.opacity = seal.toFixed(3);
    sealEl.style.transform = `translate3d(${slotX}px, 70px, -140px) scale(${lerp(1.8, 1, seal)}) rotateZ(${lerp(-90, 0, seal)}deg)`;
    const stamp = $('.gx-stamp');
    stamp.style.opacity = seal.toFixed(3);
    stamp.style.transform = `translate3d(${slotX}px, ${lerp(-40, -60, seal)}px, -140px)`;

    /* floor grid scrolls under the scene */
    stage.style.setProperty('--floor', `${p * 900}px`);
    $('.gx-floor').style.opacity = (0.55 * (1 - seg(p, 0.9, 1))).toFixed(3);

    /* captions + progress rail */
    const bands = [[-1, 0.17], [0.17, 0.45], [0.45, 0.72], [0.72, 0.9], [0.9, 2]];
    const active = bands.findIndex(([a, b]) => p >= a && p < b);
    root.querySelectorAll('.gx-cap').forEach((el, i) => el.classList.toggle('on', i === active));
    root.querySelectorAll('.gx-rail i').forEach((el, i) => el.classList.toggle('on', active >= i + 1));
    $('.gx-rail b').style.transform = `scaleY(${seg(p, 0.17, 0.9).toFixed(3)})`;
    if (active >= 3) $('.gx-slot').textContent = slotText();
  }

  function request() { if (!ticking) { ticking = true; requestAnimationFrame(render); } }
  function reset() { measure(); lastP = -1; request(); }

  if (reduce) root.classList.add('still');
  addEventListener('scroll', request, { passive: true });
  addEventListener('resize', reset);
  addEventListener('hashchange', () => setTimeout(reset, 60));
  $('.gx-time').textContent = new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  reset();
})();
