// Loads the AdSense script once, only on pages that actually have a filled-in slot (<ins class="adsbygoogle">),
// and only when the slot is near the viewport, so ads never compete with the page's own LCP.
// The loader is an external file from pagead2.googlesyndication.com (allowed by the CSP in vercel.json);
// no inline script is used.
declare global {
  interface Window {
    adsbygoogle?: unknown[];
  }
}

const LOADER = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
let loading = false;

function loadLoader(client: string): void {
  if (loading) return;
  loading = true;
  const s = document.createElement('script');
  s.async = true;
  s.crossOrigin = 'anonymous';
  s.src = `${LOADER}?client=${encodeURIComponent(client)}`;
  document.head.appendChild(s);
}

function fill(ins: HTMLElement): void {
  if (ins.dataset.adQueued) return;
  ins.dataset.adQueued = '1';
  loadLoader(ins.dataset.adClient ?? '');
  (window.adsbygoogle = window.adsbygoogle || []).push({});
}

export function initAdSlots(): void {
  const slots = [...document.querySelectorAll<HTMLElement>('ins.adsbygoogle[data-ad-client]')];
  if (!slots.length) return;
  if (!('IntersectionObserver' in window)) return slots.forEach(fill);
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        io.unobserve(e.target);
        fill(e.target as HTMLElement);
      }
    },
    { rootMargin: '400px 0px' },
  );
  slots.forEach((s) => io.observe(s));
}
