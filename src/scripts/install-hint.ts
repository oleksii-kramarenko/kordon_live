// «Додати на головний екран»: a compact, dismissible hint for phones, never on the first visit, never on the map home
// page (nothing may cover the map), never inside the installed app. Android / Chrome: the browser's own install
// prompt when it offers one (beforeinstallprompt), otherwise a one-line instruction; iPhone / iPad: Safari's
// «Поділитися → На екран Додому». Dismissal is remembered for 30 days. `?install-hint=1` forces it (tests, QA).
const KEY_VISITS = 'kl_visits';
const KEY_DISMISSED = 'kl_install_hint_dismissed_at';
const SNOOZE_MS = 30 * 24 * 3600 * 1000;
const MIN_VISITS = 2;

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;

const store = {
  get: (k: string) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v);
    } catch {
      // private mode: the hint simply shows again later
    }
  },
};

export type Platform = 'ios' | 'android' | 'other';

export function detectPlatform(ua: string, maxTouchPoints = 0): Platform {
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'other';
}

/** Instruction for browsers without an install prompt. */
export function instructionFor(p: Platform): string {
  return p === 'ios'
    ? 'Safari: «Поділитися» ⬆︎ → «На екран Додому».'
    : 'Меню браузера ⋮ → «Додати на головний екран».';
}

export function shouldShow(o: { visits: number; dismissedAt: number | null; now: number; standalone: boolean; coarse: boolean; home: boolean; forced: boolean }): boolean {
  if (o.forced) return true;
  if (o.standalone || o.home || !o.coarse) return false;
  if (o.visits < MIN_VISITS) return false;
  return !o.dismissedAt || o.now - o.dismissedAt > SNOOZE_MS;
}

function render(platform: Platform): void {
  if (document.getElementById('install-hint')) return;
  const el = document.createElement('aside');
  el.id = 'install-hint';
  el.setAttribute('aria-label', 'Додати Kordon Live на головний екран');
  el.className =
    'fixed inset-x-2 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-md items-center gap-3 rounded-xl border border-line bg-white p-2 pl-3 text-ink shadow-lg';
  const canPrompt = Boolean(deferred);
  el.innerHTML = `<img src="/icons/icon-192.png" alt="" width="36" height="36" class="size-9 shrink-0 rounded-lg" loading="lazy" decoding="async" />
    <p class="min-w-0 flex-1 text-sm leading-snug"><b class="block">Kordon Live на головному екрані</b><span class="text-ink-muted"></span></p>
    ${canPrompt ? '<button type="button" data-install class="tap shrink-0 rounded-lg bg-accent px-3 text-sm font-semibold text-white hover:bg-sky-800">Встановити</button>' : ''}
    <button type="button" data-install-close class="tap flex shrink-0 items-center justify-center rounded-lg text-xl text-ink-muted hover:bg-slate-100" aria-label="Закрити підказку">×</button>`;
  el.querySelector('span')!.textContent = canPrompt ? 'Черги на кордоні — одним дотиком.' : instructionFor(platform);
  const close = () => {
    store.set(KEY_DISMISSED, String(Date.now()));
    el.remove();
  };
  el.querySelector('[data-install-close]')!.addEventListener('click', close);
  el.querySelector('[data-install]')?.addEventListener('click', async () => {
    const ev = deferred;
    deferred = null;
    if (!ev) return close();
    await ev.prompt();
    await ev.userChoice.catch(() => undefined);
    close();
  });
  document.body.append(el);
}

export function initInstallHint(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    // Already on screen with the text instruction: swap it for the «Встановити» button.
    const shown = document.getElementById('install-hint');
    if (shown) {
      shown.remove();
      render(platform);
    }
  });
  window.addEventListener('appinstalled', () => {
    store.set(KEY_DISMISSED, String(Date.now()));
    document.getElementById('install-hint')?.remove();
  });

  const visits = Number(store.get(KEY_VISITS) ?? 0) + 1;
  store.set(KEY_VISITS, String(visits));
  const platform = detectPlatform(navigator.userAgent, navigator.maxTouchPoints);
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const forced = new URL(location.href).searchParams.get('install-hint') === '1';
  const hintAllowed = shouldShow({
    visits,
    dismissedAt: Number(store.get(KEY_DISMISSED)) || null,
    now: Date.now(),
    standalone,
    coarse: window.matchMedia('(pointer: coarse)').matches,
    home: location.pathname === '/' || location.pathname === '/index.html',
    // Automated browsers (E2E) get the hint only on request, so it never overlaps controls under test.
    forced,
  }) && (forced || !navigator.webdriver);
  if (!hintAllowed) return;
  // Not during the first seconds of reading: after the page has settled.
  window.setTimeout(() => render(platform), forced ? 0 : 4000);
}
