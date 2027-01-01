interface DustMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  swirlX: number;
  swirlY: number;
  radius: number;
  phase: number;
  driftSpeed: number;
  baseAlpha: number;
}

const MOTE_COUNT = 35;
const MAX_DT_SEC = 0.032;
const SWIRL_DECAY_TAU = 0.85;
const POINTER_VEL_DECAY_TAU = 0.22;

const PAUSE_SVG =
  '<svg class="h-3.5 w-3.5" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><rect x="2.5" y="2" width="3" height="10" rx="0.8" /><rect x="8.5" y="2" width="3" height="10" rx="0.8" /></svg>';
const PLAY_SVG =
  '<svg class="h-3.5 w-3.5" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><polygon points="3.5,2 12,7 3.5,12" /></svg>';

function seeded(index: number, salt: number): number {
  const x = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453123;
  return x - Math.floor(x);
}

function createMotes(width: number, height: number): DustMote[] {
  const motes: DustMote[] = [];
  for (let i = 0; i < MOTE_COUNT; i += 1) {
    motes.push({
      x: seeded(i, 1) * width,
      y: seeded(i, 2) * height,
      vx: 3.5 + seeded(i, 3) * 6.5,
      vy: 1.5 + seeded(i, 4) * 5.0,
      swirlX: 0,
      swirlY: 0,
      radius: 1.05 + seeded(i, 5) * 1.75,
      phase: seeded(i, 6) * Math.PI * 2,
      driftSpeed: 0.45 + seeded(i, 7) * 0.7,
      baseAlpha: 0.2 + seeded(i, 8) * 0.34,
    });
  }
  return motes;
}

function beamIntensityAt(x: number, y: number, width: number, height: number): number {
  if (width <= 0 || height <= 0) return 0;
  // Diagonal morning sunlight corridor entering from upper-left to lower-right
  const nx = x / width;
  const ny = y / height;
  const corridorCoord = nx - ny * 0.62;
  // Primary wide shaft centered around 0.16, secondary shaft around 0.34
  const d1 = Math.abs(corridorCoord - 0.15) / 0.22;
  const d2 = Math.abs(corridorCoord - 0.36) / 0.11;
  const shaft1 = Math.max(0, 1 - d1 * d1);
  const shaft2 = Math.max(0, 1 - d2 * d2) * 0.72;
  const falloff = Math.max(0.25, 1 - ny * 0.45);
  return Math.min(1, Math.max(shaft1, shaft2) * falloff);
}

function mountHeroScene(root: HTMLElement): void {
  if (root.dataset.heroSceneInit === 'true') return;
  root.dataset.heroSceneInit = 'true';

  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const phialButtons = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-hero-phial]'));
  const folioContainer = root.querySelector<HTMLElement>('[data-hero-folio]');
  const folioRemedy = root.querySelector<HTMLElement>('[data-hero-folio-remedy]');
  const folioPotency = root.querySelector<HTMLElement>('[data-hero-folio-potency]');
  const folioHeading = root.querySelector<HTMLElement>('[data-hero-folio-heading]');
  const folioSource = root.querySelector<HTMLElement>('[data-hero-folio-source]');
  const folioSymptomText = root.querySelector<HTMLElement>('[data-hero-folio-symptom-text]');
  const folioExcerpt = root.querySelector<HTMLElement>('[data-hero-folio-excerpt]');
  const activeCodeEl = root.querySelector<HTMLElement>('[data-hero-active-code]');
  const rxRemedyEl = root.querySelector<HTMLElement>('[data-hero-rx-remedy]');
  const rxPotencyEl = root.querySelector<HTMLElement>('[data-hero-rx-potency]');
  const motionToggle = root.querySelector<HTMLButtonElement>('[data-hero-motion-toggle]');
  const motionIcon = root.querySelector<HTMLElement>('[data-hero-motion-icon]');
  const motionText = root.querySelector<HTMLElement>('[data-hero-motion-text]');
  const canvas = root.querySelector<HTMLCanvasElement>('[data-hero-canvas]');

  const pauseLabel = root.dataset.pauseLabel ?? 'Pause ambient sunlight motion';
  const playLabel = root.dataset.playLabel ?? 'Play ambient sunlight motion';
  const pauseShort = root.dataset.pauseShort ?? 'Pause';
  const playShort = root.dataset.playShort ?? 'Play';

  // ── 1. Interactive amber phials -> Boericke 1906 folio preview ──
  let activePhialIdx = Math.max(
    0,
    phialButtons.findIndex((b) => b.getAttribute('aria-pressed') === 'true'),
  );
  let fadeTimer: number | null = null;

  function applyPhialData(btn: HTMLButtonElement): void {
    const remedy = btn.dataset.remedy ?? '';
    const potency = btn.dataset.potency ?? '';
    const heading = btn.dataset.heading ?? '';
    const source = btn.dataset.source ?? '';
    const symptom = btn.dataset.symptom ?? '';
    const excerpt = btn.dataset.excerpt ?? '';
    const code = btn.dataset.phialCode ?? '';

    if (folioRemedy) folioRemedy.textContent = remedy;
    if (folioPotency) folioPotency.textContent = potency;
    if (folioHeading) folioHeading.textContent = heading;
    if (folioSource) folioSource.textContent = source;
    if (folioSymptomText) folioSymptomText.textContent = symptom;
    if (folioExcerpt) folioExcerpt.textContent = `“${excerpt}”`;
    if (activeCodeEl) activeCodeEl.textContent = code;
    if (rxRemedyEl) rxRemedyEl.textContent = remedy;
    if (rxPotencyEl) rxPotencyEl.textContent = potency;
  }

  function selectPhial(index: number, focusButton = false): void {
    if (phialButtons.length === 0) return;
    const clamped = ((index % phialButtons.length) + phialButtons.length) % phialButtons.length;
    const btn = phialButtons[clamped]!;
    const alreadySelected = clamped === activePhialIdx && btn.getAttribute('aria-pressed') === 'true';
    activePhialIdx = clamped;

    for (let i = 0; i < phialButtons.length; i += 1) {
      phialButtons[i]!.setAttribute('aria-pressed', String(i === clamped));
    }
    if (focusButton) btn.focus();
    if (alreadySelected) return;

    if (fadeTimer !== null) {
      window.clearTimeout(fadeTimer);
      fadeTimer = null;
    }

    if (folioContainer && !reducedMotionQuery.matches) {
      folioContainer.classList.add('is-fading');
      fadeTimer = window.setTimeout(() => {
        applyPhialData(btn);
        folioContainer.classList.remove('is-fading');
        fadeTimer = null;
      }, 130);
    } else {
      applyPhialData(btn);
    }
  }

  phialButtons.forEach((btn, idx) => {
    btn.addEventListener('click', () => selectPhial(idx));
    btn.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        selectPhial(idx + 1, true);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        selectPhial(idx - 1, true);
      } else if (event.key === 'Home') {
        event.preventDefault();
        selectPhial(0, true);
      } else if (event.key === 'End') {
        event.preventDefault();
        selectPhial(phialButtons.length - 1, true);
      }
    });
  });

  // ── 2. Progressive 2D canvas sunlit beams + drifting dust motes ──
  const ctx = canvas ? canvas.getContext('2d') : null;
  let width = 0;
  let height = 0;
  let motes: DustMote[] = [];
  let rafId = 0;
  let lastTs = 0;
  let elapsed = 0;

  let userPaused = false;
  let isInView = true;
  let pointerActive = false;
  let pointerX = 0;
  let pointerY = 0;
  let pointerVx = 0;
  let pointerVy = 0;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let lastPointerTs = 0;

  function isEffectivelyPaused(): boolean {
    return userPaused || reducedMotionQuery.matches;
  }

  function syncMotionToggleUi(): void {
    const paused = isEffectivelyPaused();
    root.dataset.motionPaused = String(paused);
    if (!motionToggle) return;
    motionToggle.setAttribute('aria-pressed', String(paused));
    motionToggle.setAttribute('aria-label', paused ? playLabel : pauseLabel);
    motionToggle.setAttribute('title', paused ? playLabel : pauseLabel);
    if (motionIcon) motionIcon.innerHTML = paused ? PLAY_SVG : PAUSE_SVG;
    if (motionText) motionText.textContent = paused ? playShort : pauseShort;
  }

  function resizeCanvas(): void {
    if (!canvas || !ctx) return;
    const rect = root.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width));
    const nextH = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const prevW = width;
    const prevH = height;
    width = nextW;
    height = nextH;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (motes.length === 0) {
      motes = createMotes(width, height);
    } else if (prevW > 0 && prevH > 0) {
      const sx = width / prevW;
      const sy = height / prevH;
      for (const m of motes) {
        m.x *= sx;
        m.y *= sy;
      }
    }

    drawFrame();
  }

  function drawSunlightBeams(c: CanvasRenderingContext2D): void {
    const shimmer = reducedMotionQuery.matches ? 0 : Math.sin(elapsed * 0.45) * 0.015;

    // Primary diagonal morning window shaft
    const beam1 = c.createLinearGradient(0, 0, width * 0.72, height * 0.96);
    beam1.addColorStop(0, `rgba(255, 248, 228, ${(0.18 + shimmer).toFixed(3)})`);
    beam1.addColorStop(0.5, `rgba(235, 174, 96, ${(0.085 + shimmer * 0.5).toFixed(3)})`);
    beam1.addColorStop(1, 'rgba(229, 157, 86, 0)');

    c.save();
    c.beginPath();
    c.moveTo(-width * 0.04, 0);
    c.lineTo(width * 0.34, 0);
    c.lineTo(width * 0.86, height);
    c.lineTo(width * 0.32, height);
    c.closePath();
    c.fillStyle = beam1;
    c.fill();

    // Secondary crisp slat shaft
    const beam2 = c.createLinearGradient(width * 0.2, 0, width * 0.82, height);
    beam2.addColorStop(0, `rgba(255, 245, 218, ${(0.12 - shimmer * 0.6).toFixed(3)})`);
    beam2.addColorStop(0.6, 'rgba(229, 157, 86, 0.045)');
    beam2.addColorStop(1, 'rgba(229, 157, 86, 0)');

    c.beginPath();
    c.moveTo(width * 0.24, 0);
    c.lineTo(width * 0.4, 0);
    c.lineTo(width * 0.92, height);
    c.lineTo(width * 0.72, height);
    c.closePath();
    c.fillStyle = beam2;
    c.fill();
    c.restore();
  }

  function drawFrame(): void {
    if (!ctx || width <= 0 || height <= 0) return;
    ctx.clearRect(0, 0, width, height);
    drawSunlightBeams(ctx);

    for (const m of motes) {
      const lit = beamIntensityAt(m.x, m.y, width, height);
      const twinkle = reducedMotionQuery.matches
        ? 0.85
        : 0.72 + 0.28 * Math.sin(elapsed * 1.4 + m.phase);
      const alpha = Math.min(0.82, (m.baseAlpha * 0.38 + lit * 0.52) * twinkle);

      if (lit > 0.22) {
        const glowRadius = m.radius * (2.6 + lit * 2.1);
        const halo = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, glowRadius);
        halo.addColorStop(0, `rgba(255, 244, 214, ${(alpha * 0.72).toFixed(3)})`);
        halo.addColorStop(0.45, `rgba(229, 157, 86, ${(alpha * 0.32).toFixed(3)})`);
        halo.addColorStop(1, 'rgba(229, 157, 86, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(m.x, m.y, glowRadius, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle =
        lit > 0.25
          ? `rgba(255, 250, 236, ${Math.min(0.9, alpha + 0.14).toFixed(3)})`
          : `rgba(158, 80, 10, ${(alpha * 0.45).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function stepPhysics(dt: number): void {
    elapsed += dt;
    const swirlDecay = Math.exp(-dt / SWIRL_DECAY_TAU);
    const pointerDecay = Math.exp(-dt / POINTER_VEL_DECAY_TAU);

    pointerVx *= pointerDecay;
    pointerVy *= pointerDecay;

    const influenceRadius = 118;
    const influenceRadiusSq = influenceRadius * influenceRadius;
    const hasPointerImpulse = pointerActive && (Math.abs(pointerVx) > 2 || Math.abs(pointerVy) > 2);

    for (const m of motes) {
      if (hasPointerImpulse) {
        const dx = m.x - pointerX;
        const dy = m.y - pointerY;
        const distSq = dx * dx + dy * dy;
        if (distSq < influenceRadiusSq && distSq > 1) {
          const dist = Math.sqrt(distSq);
          const falloff = 1 - dist / influenceRadius;
          // Gentle tangential + trailing swirl impulse
          const impulse = falloff * falloff * 0.22;
          m.swirlX += (pointerVx * impulse - (dy / dist) * 14 * falloff) * dt;
          m.swirlY += (pointerVy * impulse + (dx / dist) * 14 * falloff) * dt;
        }
      }

      m.swirlX *= swirlDecay;
      m.swirlY *= swirlDecay;

      const swayX = Math.sin(elapsed * m.driftSpeed + m.phase) * 5.2;
      const swayY = Math.cos(elapsed * (m.driftSpeed * 0.78) + m.phase * 1.3) * 3.6;

      m.x += (m.vx + swayX + m.swirlX) * dt;
      m.y += (m.vy + swayY + m.swirlY) * dt;

      const pad = 12;
      if (m.x > width + pad) m.x = -pad;
      if (m.x < -pad) m.x = width + pad;
      if (m.y > height + pad) m.y = -pad;
      if (m.y < -pad) m.y = height + pad;
    }
  }

  function canRunLoop(): boolean {
    return (
      Boolean(ctx) &&
      !userPaused &&
      !reducedMotionQuery.matches &&
      isInView &&
      !document.hidden
    );
  }

  function stopLoop(): void {
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    lastTs = 0;
  }

  function tick(ts: number): void {
    if (!canRunLoop()) {
      stopLoop();
      return;
    }
    const dt = lastTs ? Math.min(MAX_DT_SEC, Math.max(0.001, (ts - lastTs) / 1000)) : 1 / 60;
    lastTs = ts;
    stepPhysics(dt);
    drawFrame();
    rafId = window.requestAnimationFrame(tick);
  }

  function updateLoopState(): void {
    syncMotionToggleUi();
    if (canRunLoop()) {
      if (!rafId) {
        lastTs = 0;
        rafId = window.requestAnimationFrame(tick);
      }
    } else {
      stopLoop();
      drawFrame();
    }
  }

  // Pointer swirl listener (passive so touch/scroll stays unblocked)
  root.addEventListener(
    'pointermove',
    (event: PointerEvent) => {
      if (isEffectivelyPaused()) return;
      const rect = root.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      const now = performance.now();
      if (pointerActive && lastPointerTs > 0) {
        const dt = Math.max(0.008, (now - lastPointerTs) / 1000);
        const rawVx = (x - lastPointerX) / dt;
        const rawVy = (y - lastPointerY) / dt;
        // Clamp velocity so fast pointer sweeps produce a soft, calm eddy
        pointerVx = Math.max(-420, Math.min(420, rawVx));
        pointerVy = Math.max(-420, Math.min(420, rawVy));
      }
      pointerX = x;
      pointerY = y;
      lastPointerX = x;
      lastPointerY = y;
      lastPointerTs = now;
      pointerActive = true;
    },
    { passive: true },
  );

  root.addEventListener(
    'pointerleave',
    () => {
      pointerActive = false;
      lastPointerTs = 0;
    },
    { passive: true },
  );

  // User Pause / Play toggle
  motionToggle?.addEventListener('click', () => {
    if (reducedMotionQuery.matches) {
      userPaused = true;
      updateLoopState();
      return;
    }
    userPaused = !userPaused;
    updateLoopState();
  });

  // Pause immediately when tab hidden
  document.addEventListener('visibilitychange', () => {
    updateLoopState();
  });

  // Pause immediately when scrolled off-screen
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          isInView = entry.isIntersecting;
        }
        updateLoopState();
      },
      { threshold: 0.05 },
    );
    io.observe(root);
  }

  // React to system prefers-reduced-motion changes
  const onReducedMotionChange = (): void => {
    updateLoopState();
  };
  if (typeof reducedMotionQuery.addEventListener === 'function') {
    reducedMotionQuery.addEventListener('change', onReducedMotionChange);
  }

  // Crisp DPR-aware canvas sizing
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => resizeCanvas());
    ro.observe(root);
  } else {
    window.addEventListener('resize', resizeCanvas, { passive: true });
  }

  resizeCanvas();
  updateLoopState();
}

export function initHeroScene(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const scenes = document.querySelectorAll<HTMLElement>('[data-hero-scene]');
  scenes.forEach((scene) => mountHeroScene(scene));
}

initHeroScene();
