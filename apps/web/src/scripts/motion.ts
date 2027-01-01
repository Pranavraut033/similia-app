const progressBar = document.querySelector<HTMLElement>('[data-scroll-progress]');

let scrollRaf = 0;
function updateScrollProgress() {
  scrollRaf = 0;
  if (progressBar) {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const ratio = Math.min(1, Math.max(0, window.scrollY / maxScroll));
    progressBar.style.transform = `scaleX(${ratio.toFixed(4)})`;
  }
}

function scheduleProgress() {
  if (scrollRaf) return;
  scrollRaf = window.requestAnimationFrame(updateScrollProgress);
}

window.addEventListener('scroll', scheduleProgress, { passive: true });
window.addEventListener('resize', scheduleProgress, { passive: true });
updateScrollProgress();

// Scroll-triggered reveal: runs once per element, never replays on scroll back.
const revealNodes = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));

function markVisible(el: HTMLElement) {
  if (el.dataset.reveal === 'card') el.style.setProperty('--rise', '20px');
  el.setAttribute('data-reveal', 'visible');
}

if (revealNodes.length > 0 && 'IntersectionObserver' in window) {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target as HTMLElement;
        markVisible(target);
        observer.unobserve(target);
      }
    },
    {
      rootMargin: '0px 0px -15% 0px',
      threshold: 0.05,
    },
  );

  for (const node of revealNodes) {
    const rect = node.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.92) {
      markVisible(node);
    } else {
      observer.observe(node);
    }
  }
} else {
  for (const node of revealNodes) markVisible(node);
}

// Active section scroll-spy for [data-nav-link] anchors.
const navLinks = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-nav-link]'));
if (navLinks.length > 0 && 'IntersectionObserver' in window) {
  const linksBySectionId = new Map<string, HTMLAnchorElement[]>();

  for (const link of navLinks) {
    const href = link.getAttribute('href') ?? '';
    const hashIndex = href.indexOf('#');
    if (hashIndex === -1) continue;
    const sectionId = href.slice(hashIndex + 1);
    if (!sectionId) continue;
    const group = linksBySectionId.get(sectionId) ?? [];
    group.push(link);
    linksBySectionId.set(sectionId, group);
  }

  const trackedSections = Array.from(document.querySelectorAll<HTMLElement>('section[id]')).filter(
    (section) => linksBySectionId.has(section.id),
  );

  if (trackedSections.length > 0) {
    const visibleSectionIds = new Set<string>();
    let activeSectionId: string | null = null;

    const setActiveSection = (nextId: string | null) => {
      if (nextId === activeSectionId) return;
      activeSectionId = nextId;
      for (const [id, links] of linksBySectionId.entries()) {
        const isCurrent = id === nextId;
        for (const link of links) {
          if (isCurrent) {
            link.setAttribute('aria-current', 'true');
          } else {
            link.removeAttribute('aria-current');
          }
        }
      }
    };

    const spyObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).id;
          if (entry.isIntersecting) {
            visibleSectionIds.add(id);
          } else {
            visibleSectionIds.delete(id);
          }
        }

        const current = trackedSections.find((section) => visibleSectionIds.has(section.id));
        if (current) {
          setActiveSection(current.id);
        } else {
          const firstSection = trackedSections[0];
          if (firstSection && firstSection.getBoundingClientRect().top > window.innerHeight * 0.4) {
            setActiveSection(null);
          }
        }
      },
      {
        rootMargin: '-20% 0px -60% 0px',
        threshold: 0,
      },
    );

    for (const section of trackedSections) {
      spyObserver.observe(section);
    }
  }
}
