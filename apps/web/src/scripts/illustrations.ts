type DrawableSvgShape =
  | SVGPathElement
  | SVGLineElement
  | SVGPolylineElement
  | SVGRectElement
  | SVGCircleElement;

const ambientElements = new Set<HTMLElement>();
const ambientVisibility = new WeakMap<HTMLElement, boolean>();
let visibilityListenerBound = false;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function syncAmbientState(el: HTMLElement): void {
  const inView = ambientVisibility.get(el) ?? true;
  const hidden = typeof document !== 'undefined' && document.hidden;
  el.classList.toggle('is-offscreen', !inView || hidden);
}

function initConsentGraphics(): void {
  const roots = document.querySelectorAll<HTMLElement>('[data-consent-graphic]');
  roots.forEach((root) => {
    if (root.dataset.ilInit === 'true') return;
    root.dataset.ilInit = 'true';

    const toggleBtn = root.querySelector<HTMLButtonElement>('[data-consent-toggle]');
    const statusWrap = root.querySelector<HTMLElement>('[data-consent-status]');
    const statusText = root.querySelector<HTMLElement>('[data-consent-status-text]') ?? statusWrap;

    if (!toggleBtn) return;

    const applyState = (state: 'open' | 'revoked'): void => {
      const isRevoked = state === 'revoked';
      root.dataset.state = state;
      toggleBtn.setAttribute('aria-pressed', String(isRevoked));

      const nextBtnLabel = isRevoked
        ? toggleBtn.dataset.labelRevoked
        : toggleBtn.dataset.labelOpen;
      if (nextBtnLabel) {
        toggleBtn.textContent = nextBtnLabel;
      }

      if (statusWrap && statusText) {
        const nextStatus = isRevoked
          ? statusWrap.dataset.statusRevoked
          : statusWrap.dataset.statusOpen;
        if (nextStatus) {
          statusText.textContent = nextStatus;
        }
      }
    };

    toggleBtn.addEventListener('click', () => {
      const current = root.dataset.state === 'revoked' ? 'revoked' : 'open';
      applyState(current === 'open' ? 'revoked' : 'open');
    });
  });
}

function initLibraryGraphics(): void {
  const roots = document.querySelectorAll<HTMLElement>('[data-library-graphic]');
  roots.forEach((root) => {
    if (root.dataset.ilInit === 'true') return;
    root.dataset.ilInit = 'true';

    const spines = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-book-spine]'));
    if (spines.length === 0) return;

    const slotReadout = root.querySelector<HTMLElement>('[data-book-slot-readout]');
    const yearEl = root.querySelector<HTMLElement>('[data-book-year]');
    const titleEl = root.querySelector<HTMLElement>('[data-book-title]');
    const authorEl = root.querySelector<HTMLElement>('[data-book-author]');
    const kindEl = root.querySelector<HTMLElement>('[data-book-kind]');
    const licenseEl = root.querySelector<HTMLElement>('[data-book-license]');
    const excerptWrap = root.querySelector<HTMLElement>('[data-book-excerpt-wrap]');
    const excerptLabelEl = root.querySelector<HTMLElement>('[data-book-excerpt-label]');
    const excerptEl = root.querySelector<HTMLElement>('[data-book-excerpt]');

    let activeIndex = 0;

    const selectBook = (rawIndex: number, moveFocus: boolean): void => {
      if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= spines.length) {
        return;
      }
      const selected = spines[rawIndex];
      if (!selected) return;

      activeIndex = rawIndex;
      root.dataset.activeIndex = String(rawIndex);
      root.style.setProperty('--active-slot', String(rawIndex));

      spines.forEach((btn, idx) => {
        const isSelected = idx === rawIndex;
        btn.setAttribute('aria-pressed', String(isSelected));
        btn.dataset.active = isSelected ? 'true' : 'false';
      });

      if (slotReadout) {
        const num = String(rawIndex + 1).padStart(2, '0');
        const total = String(spines.length).padStart(2, '0');
        slotReadout.textContent = `${num} / ${total}`;
      }

      if (yearEl && selected.dataset.year !== undefined) {
        yearEl.textContent = selected.dataset.year;
      }
      if (titleEl && selected.dataset.title !== undefined) {
        titleEl.textContent = selected.dataset.title;
      }
      if (authorEl && selected.dataset.author !== undefined) {
        authorEl.textContent = selected.dataset.author;
      }
      if (kindEl && selected.dataset.kind !== undefined) {
        kindEl.textContent = selected.dataset.kind;
      }
      if (licenseEl && selected.dataset.license !== undefined) {
        licenseEl.textContent = selected.dataset.license;
      }
      if (excerptLabelEl && selected.dataset.excerptLabel !== undefined) {
        excerptLabelEl.textContent = selected.dataset.excerptLabel;
      }
      if (excerptEl && selected.dataset.excerpt !== undefined) {
        excerptEl.textContent = selected.dataset.excerpt;
      }
      if (excerptWrap && selected.dataset.hasExcerpt !== undefined) {
        excerptWrap.dataset.hasExcerpt = selected.dataset.hasExcerpt;
      }

      if (moveFocus) {
        selected.focus();
      }

      root.dispatchEvent(
        new CustomEvent('similia:book-select', {
          bubbles: true,
          detail: { index: rawIndex },
        }),
      );
    };

    spines.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        selectBook(idx, false);
      });

      btn.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          selectBook((activeIndex + 1) % spines.length, true);
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          selectBook((activeIndex - 1 + spines.length) % spines.length, true);
        } else if (event.key === 'Home') {
          event.preventDefault();
          selectBook(0, true);
        } else if (event.key === 'End') {
          event.preventDefault();
          selectBook(spines.length - 1, true);
        }
      });
    });
  });
}

function initPrivacyGraphics(): void {
  const roots = document.querySelectorAll<HTMLElement>('[data-privacy-graphic]');
  roots.forEach((root) => {
    if (root.dataset.ilInit === 'true') return;
    root.dataset.ilInit = 'true';

    const toggleBtn = root.querySelector<HTMLButtonElement>('[data-privacy-toggle]');
    const statusWrap = root.querySelector<HTMLElement>('[data-privacy-status]');
    const statusText = root.querySelector<HTMLElement>('[data-privacy-status-text]') ?? statusWrap;
    const statusDetail = root.querySelector<HTMLElement>('[data-privacy-status-detail]');

    if (!toggleBtn) return;

    const applyState = (state: 'paired' | 'revoked'): void => {
      const isRevoked = state === 'revoked';
      root.dataset.state = state;
      toggleBtn.setAttribute('aria-pressed', String(isRevoked));

      const nextBtnLabel = isRevoked
        ? toggleBtn.dataset.labelRevoked
        : toggleBtn.dataset.labelPaired;
      if (nextBtnLabel) {
        toggleBtn.textContent = nextBtnLabel;
      }

      if (statusWrap && statusText) {
        const nextStatus = isRevoked
          ? statusWrap.dataset.statusRevoked
          : statusWrap.dataset.statusPaired;
        if (nextStatus) {
          statusText.textContent = nextStatus;
        }
      }

      if (statusWrap && statusDetail) {
        const nextDetail = isRevoked
          ? statusWrap.dataset.detailRevoked
          : statusWrap.dataset.detailPaired;
        if (nextDetail) {
          statusDetail.textContent = nextDetail;
        }
      }
    };

    toggleBtn.addEventListener('click', () => {
      const current = root.dataset.state === 'revoked' ? 'revoked' : 'paired';
      applyState(current === 'paired' ? 'revoked' : 'paired');
    });
  });
}

function getDrawableShapes(svg: SVGSVGElement): Array<{ shape: DrawableSvgShape; length: number }> {
  const candidates = svg.querySelectorAll<DrawableSvgShape>('path, line, polyline, rect, circle');
  const results: Array<{ shape: DrawableSvgShape; length: number }> = [];

  candidates.forEach((shape) => {
    if (shape.closest('[data-no-draw]')) return;
    const strokeAttr = shape.getAttribute('stroke');
    if (strokeAttr === 'none') return;
    const resolvedStroke = strokeAttr ?? shape.closest('[stroke]')?.getAttribute('stroke');
    if (!resolvedStroke || resolvedStroke === 'none') return;
    if (shape.hasAttribute('stroke-dasharray')) return;
    if (typeof shape.getTotalLength !== 'function') return;

    try {
      const length = shape.getTotalLength();
      if (Number.isFinite(length) && length > 0.5) {
        results.push({ shape, length });
      }
    } catch {
      // Ignore shapes whose geometry cannot be measured in this environment.
    }
  });

  return results;
}

function initSvgDrawReveal(): void {
  const svgs = document.querySelectorAll<SVGSVGElement>('svg[data-svg-draw]');
  if (svgs.length === 0) return;

  const reduced = prefersReducedMotion();
  const supportsObserver = typeof IntersectionObserver !== 'undefined';

  const revealInstant = (svg: SVGSVGElement): void => {
    svg.dataset.drawn = 'true';
  };

  const pendingSvgs: Array<{
    svg: SVGSVGElement;
    shapes: Array<{ shape: DrawableSvgShape; length: number }>;
  }> = [];

  svgs.forEach((svg) => {
    if (svg.dataset.ilDrawInit === 'true') return;
    svg.dataset.ilDrawInit = 'true';

    if (reduced || !supportsObserver) {
      revealInstant(svg);
      return;
    }

    const rect = svg.getBoundingClientRect();
    const alreadyVisible =
      typeof window !== 'undefined' &&
      rect.height > 0 &&
      rect.top < window.innerHeight * 0.94 &&
      rect.bottom > 0;

    if (alreadyVisible) {
      revealInstant(svg);
      return;
    }

    const shapes = getDrawableShapes(svg);
    if (shapes.length === 0) {
      revealInstant(svg);
      return;
    }

    shapes.forEach(({ shape, length }) => {
      const lenStr = `${length.toFixed(2)}`;
      shape.style.strokeDasharray = lenStr;
      shape.style.strokeDashoffset = lenStr;
      shape.style.transition = 'none';
    });

    pendingSvgs.push({ svg, shapes });
  });

  if (pendingSvgs.length === 0 || !supportsObserver) return;

  const shapeMap = new WeakMap<SVGSVGElement, Array<{ shape: DrawableSvgShape; length: number }>>();
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const svg = entry.target as SVGSVGElement;
        observer.unobserve(svg);

        const shapes = shapeMap.get(svg);
        if (!shapes) return;
        shapeMap.delete(svg);

        requestAnimationFrame(() => {
          shapes.forEach(({ shape }, idx) => {
            const delayMs = Math.min(idx * 35, 280);
            shape.style.transition = `stroke-dashoffset 520ms cubic-bezier(0.2, 0, 0, 1) ${delayMs}ms`;
            shape.style.strokeDashoffset = '0';
          });
          svg.dataset.drawn = 'true';
        });
      });
    },
    { threshold: 0.15 },
  );

  pendingSvgs.forEach(({ svg, shapes }) => {
    shapeMap.set(svg, shapes);
    observer.observe(svg);
  });
}

function initAmbientMotionPause(): void {
  const roots = document.querySelectorAll<HTMLElement>('[data-ambient-svg]');
  if (roots.length === 0) return;

  const newRoots: HTMLElement[] = [];
  roots.forEach((el) => {
    if (el.dataset.ilAmbientInit === 'true') return;
    el.dataset.ilAmbientInit = 'true';
    ambientElements.add(el);
    ambientVisibility.set(el, true);
    newRoots.push(el);
  });

  if (!visibilityListenerBound) {
    visibilityListenerBound = true;
    document.addEventListener('visibilitychange', () => {
      ambientElements.forEach((el) => {
        syncAmbientState(el);
      });
    });
  }

  if (newRoots.length === 0) return;

  if (typeof IntersectionObserver === 'undefined') {
    newRoots.forEach((el) => syncAmbientState(el));
    return;
  }

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        const el = entry.target as HTMLElement;
        ambientVisibility.set(el, entry.isIntersecting);
        syncAmbientState(el);
      });
    },
    { threshold: 0.05 },
  );

  newRoots.forEach((el) => {
    observer.observe(el);
  });
}

export function initIllustrations(): void {
  if (typeof document === 'undefined') return;
  initConsentGraphics();
  initLibraryGraphics();
  initPrivacyGraphics();
  initSvgDrawReveal();
  initAmbientMotionPause();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initIllustrations(), { once: true });
  } else {
    initIllustrations();
  }
}
