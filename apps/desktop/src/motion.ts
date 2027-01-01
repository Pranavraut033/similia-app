import { useLayoutEffect, useRef, type RefObject } from 'react';

const still = matchMedia('(prefers-reduced-motion: reduce)');

/** When a list changes, its rows (`data-slide`) travel from where they were to where they belong. */
export function useSlide(box: RefObject<HTMLElement | null>, order: string): void {
  const was = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const now = new Map<string, number>();
    const top = box.current?.getBoundingClientRect().top ?? 0;
    for (const el of box.current?.querySelectorAll<HTMLElement>('[data-slide]') ?? []) {
      const id = el.dataset.slide!;
      const y = el.getBoundingClientRect().top - top;
      now.set(id, y);
      const from = was.current.get(id);
      if (still.matches || was.current.size === 0) continue;
      if (from === undefined) el.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
      else if (from !== y) el.animate([{ transform: `translateY(${from - y}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    }
    was.current = now;
  }, [order]);
}
