// «Поділитися» button for a checkpoint (home drawer and checkpoint page).
// Mobile (touch screen with the Web Share API): the system share sheet (Telegram, Viber, …).
// Elsewhere, or if the share sheet fails: the direct link to the checkpoint page is copied, with «Посилання скопійовано ✓».
import type { LiveRow } from '../lib/live.ts';
import { itemsFor } from '../lib/queue.ts';
import { DIRECTION, STATUS, VEHICLE_LABEL, classifyWait, splitWait, statusOfKind, type VehicleType } from '../lib/status.ts';
import { writeClipboard } from './copy-coords.ts';

const SHARE_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M12 15V3m0 0L7.5 7.5M12 3l4.5 4.5M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>';
const CHECK_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

export const SHARE_BTN_CLS =
  'tap inline-flex items-center justify-center gap-1.5 rounded-lg border border-line bg-white px-3 text-sm font-semibold text-ink hover:border-accent hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/** Absolute URL of a checkpoint page on the current host (works on Vercel previews too). */
export const kppUrl = (corridor: string, slug: string) => new URL(`/${corridor}/${slug}`, location.origin).href;

/** 45 → «45 хв», 135 → «2 год 15 хв», 8520 → «142 год». */
function waitText(min: number): string {
  const { h, m } = splitWait(Math.round(min));
  if (!h) return `${m} хв`;
  return m ? `${h} год ${m} хв` : `${h} год`;
}

/** «Черга на КПП Ягодин — Дорогуськ: Легкові EU → UA 45 хв (мала черга), Вантажні — немає свіжих даних.» */
export function shareText(title: string, types: VehicleType[], items: LiveRow | null, staleMin: number): string {
  if (!items) return `Черга на КПП ${title} онлайн — Kordon Live.`;
  const parts = types.flatMap((t) => {
    const list = itemsFor(items, t, 'all')
      .map((item) => ({ item, kind: classifyWait(item, { staleAfterMin: staleMin }) }))
      .filter(({ kind }) => kind === 'measured' || kind === 'under_one_hour' || kind === 'confirmed_zero');
    if (!list.length) return [`${VEHICLE_LABEL[t]} — немає свіжих даних`];
    return list.map(({ item, kind }) => {
      const s = statusOfKind(item, kind);
      const wait = kind === 'under_one_hour' ? 'менше 1 год' : waitText(item.official_wait_min!);
      return `${VEHICLE_LABEL[t]} ${DIRECTION[item.direction].arrow} ${wait} (${STATUS[s].label.toLowerCase()})`;
    });
  });
  return `Черга на КПП ${title}: ${parts.join(', ')}.`;
}

/** Sets what a share button shares (called again when live data arrives). */
export function setShare(btn: HTMLElement, url: string, title: string, text: string): void {
  btn.dataset.shareUrl = url;
  btn.dataset.shareTitle = title;
  btn.dataset.shareText = text;
}

let toastEl: HTMLElement | null = null;
let toastTimer = 0;
function toast(message: string): void {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.setAttribute('role', 'status');
    toastEl.className =
      'pointer-events-none fixed left-1/2 top-16 z-50 -translate-x-1/2 rounded-full bg-ink px-4 py-2 text-sm font-semibold text-white shadow-lg transition-opacity duration-200 opacity-0';
    document.body.append(toastEl);
  }
  toastEl.textContent = message;
  toastEl.classList.remove('opacity-0');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl?.classList.add('opacity-0'), 2200);
}

function flash(btn: HTMLElement, ok: boolean): void {
  const icon = btn.querySelector<HTMLElement>('[data-share-icon]');
  if (!icon) return;
  icon.innerHTML = ok ? CHECK_ICON : SHARE_ICON;
  btn.classList.toggle('text-emerald-700', ok);
  window.clearTimeout(Number(btn.dataset.shareTimer));
  btn.dataset.shareTimer = String(
    window.setTimeout(() => {
      icon.innerHTML = SHARE_ICON;
      btn.classList.remove('text-emerald-700');
    }, 2200),
  );
}

const useShareSheet = () =>
  typeof navigator.share === 'function' && window.matchMedia('(pointer: coarse)').matches;

async function share(btn: HTMLElement): Promise<void> {
  const url = btn.dataset.shareUrl || location.href;
  const title = btn.dataset.shareTitle || document.title;
  const text = btn.dataset.shareText || '';
  if (useShareSheet()) {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (e) {
      if ((e as DOMException)?.name === 'AbortError') return; // the user closed the share sheet
      // Otherwise (NotAllowedError, unsupported data in an in-app WebView) fall back to copying the link.
    }
  }
  const ok = await writeClipboard(url);
  flash(btn, ok);
  toast(ok ? 'Посилання скопійовано ✓' : 'Не вдалося скопіювати посилання');
}

let bound = false;
/** One delegated listener for every [data-share] button, including ones rendered later. */
export function initShare(): void {
  if (bound) return;
  bound = true;
  document.addEventListener('click', (e) => {
    const btn = (e.target as Element | null)?.closest<HTMLElement>('[data-share]');
    if (btn) void share(btn);
  });
}

/** Button markup; the icon lives in [data-share-icon] so the click feedback can swap it. */
export const shareButtonInner = `<span data-share-icon class="flex">${SHARE_ICON}</span><span>Поділитися</span>`;
/** Same, icon-only below 420 px (drawer header on phones, so the checkpoint name keeps its room). */
export const shareButtonInnerCompact = `<span data-share-icon class="flex">${SHARE_ICON}</span><span class="max-[419px]:sr-only">Поділитися</span>`;
