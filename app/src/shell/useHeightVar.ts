import { useEffect, useRef } from 'react';

/**
 * Publishes the size of the element the returned ref is on as the CSS variable `name` on its parent, and
 * keeps it current through a ResizeObserver (#183). `height` is the element's own height; `bottom` is its
 * bottom edge from the top of its offset parent, its top offset included. Stylesheets give the variable a
 * fallback for the first frame and for browsers without ResizeObserver.
 */
export function useHeightVar<T extends HTMLElement>(name: string, size: 'height' | 'bottom' = 'height') {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    const parent = el?.parentElement;
    if (!el || !parent || typeof ResizeObserver === 'undefined') return;
    const publish = () => {
      const px = size === 'bottom' ? el.offsetTop + el.offsetHeight : el.offsetHeight;
      parent.style.setProperty(name, `${px}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      parent.style.removeProperty(name);
    };
  }, [name, size]);
  return ref;
}
