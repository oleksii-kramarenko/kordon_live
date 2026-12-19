// «Поділитися» button for a checkpoint (home drawer and checkpoint page). A click opens the share card (<dialog>):
// a preview of the ready message (status, both names, update time, direct link) and one-tap buttons for Telegram,
// Viber and WhatsApp, «Копіювати текст», and the system share sheet where the Web Share API exists.
import type { LiveRow } from '../lib/live.ts';
import { itemsFor } from '../lib/queue.ts';
import { DIRECTION, STATUS, VEHICLE_LABEL, classifyWait, formatKyivTime, splitWait, statusOfKind, type VehicleType } from '../lib/status.ts';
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

export interface ShareOpts {
  /** «Польща»: shown as «(Україна — Польща)». */
  countryUa?: string;
  now?: number;
}

/**
 * Ready-to-send message for Telegram / Viber / WhatsApp (without the link, which goes separately):
 *   🚗 КПП Шегині — Медика (Україна — Польща)
 *   • Легкові UA → PL: 45 хв (мала черга)
 *   • Вантажні: немає свіжих даних
 *   🕒 Оновлено 14:20 (Київ) · єЧерга
 * Only fresh, unambiguous values are quoted (same rules as the page); stale ones say «немає свіжих даних».
 */
export function shareText(title: string, types: VehicleType[], items: LiveRow | null, staleMin: number, opts: ShareOpts = {}): string {
  const head = `🚗 КПП ${title}${opts.countryUa ? ` (Україна — ${opts.countryUa})` : ''}`;
  if (!items) return `${head}\nАктуальна черга онлайн — Kordon Live.`;
  const sources = new Set<string>();
  let latest = '';
  const lines = types.flatMap((t) => {
    const list = itemsFor(items, t, 'all')
      .map((item) => ({ item, kind: classifyWait(item, { staleAfterMin: staleMin }) }))
      .filter(({ kind }) => kind === 'measured' || kind === 'under_one_hour' || kind === 'confirmed_zero');
    if (!list.length) return [`• ${VEHICLE_LABEL[t]}: немає свіжих даних`];
    return list.map(({ item, kind }) => {
      sources.add(item.source_name);
      if (item.updated_at > latest) latest = item.updated_at;
      const s = statusOfKind(item, kind);
      const wait = kind === 'under_one_hour' ? 'менше 1 год' : waitText(item.official_wait_min!);
      const cnt = item.official_vehicles_cnt ? `, ${item.official_vehicles_cnt} авто` : '';
      return `• ${VEHICLE_LABEL[t]} ${DIRECTION[item.direction].arrow}: ${wait}${cnt} (${STATUS[s].label.toLowerCase()})`;
    });
  });
  const updated = latest ? `🕒 Оновлено ${formatKyivTime(latest, opts.now)} (Київ) · ${[...sources].join(', ')}` : '🕒 Свіжих офіційних даних зараз немає';
  return [head, ...lines, updated].join('\n');
}

/** Text + link as one message (WhatsApp, Viber and «Копіювати текст» take a single text field). */
export const shareMessage = (text: string, url: string) => `${text}\n👉 ${url}`;

/** Direct links of the share card. Telegram takes the link and the text separately. */
export function shareLinks(text: string, url: string): { key: string; label: string; href: string }[] {
  const msg = encodeURIComponent(shareMessage(text, url));
  return [
    { key: 'telegram', label: 'Telegram', href: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}` },
    { key: 'viber', label: 'Viber', href: `viber://forward?text=${msg}` },
    { key: 'whatsapp', label: 'WhatsApp', href: `https://wa.me/?text=${msg}` },
  ];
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

let dialog: HTMLDialogElement | null = null;

function shareDialog(): HTMLDialogElement {
  if (dialog) return dialog;
  dialog = document.createElement('dialog');
  dialog.id = 'share-card';
  dialog.setAttribute('aria-labelledby', 'share-card-title');
  dialog.className =
    'm-auto w-[min(26rem,calc(100vw-1.5rem))] rounded-2xl border border-line bg-white p-0 text-ink shadow-2xl backdrop:bg-slate-900/50 max-sm:mb-2';
  dialog.innerHTML = `<div class="p-4">
    <div class="flex items-center gap-2"><h2 id="share-card-title" class="flex-1 text-base font-bold text-brand">Поділитися статусом КПП</h2>
      <button type="button" data-share-close class="tap flex items-center justify-center rounded-lg text-xl text-ink-muted hover:bg-slate-100" aria-label="Закрити">×</button></div>
    <p id="share-card-text" class="mt-2 max-h-48 overflow-auto rounded-lg bg-page p-3 text-sm whitespace-pre-line num"></p>
    <div id="share-card-links" class="mt-3 grid grid-cols-3 gap-2"></div>
    <div class="mt-2 grid grid-cols-2 gap-2">
      <button type="button" data-share-copy class="${SHARE_BTN_CLS}">Копіювати текст</button>
      <button type="button" data-share-native class="${SHARE_BTN_CLS}">Інші додатки…</button>
    </div>
  </div>`;
  document.body.append(dialog);
  dialog.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t === dialog || t.closest('[data-share-close]')) dialog!.close();
  });
  return dialog;
}

const BRAND_BTN: Record<string, string> = {
  telegram: 'bg-[#229ED9] text-white hover:brightness-95',
  viber: 'bg-[#7360F2] text-white hover:brightness-95',
  whatsapp: 'bg-[#1F8F4E] text-white hover:brightness-95',
};

function share(btn: HTMLElement): void {
  const url = btn.dataset.shareUrl || location.href;
  const title = btn.dataset.shareTitle || document.title;
  const text = btn.dataset.shareText || title;
  const message = shareMessage(text, url);
  const d = shareDialog();
  d.querySelector('#share-card-text')!.textContent = message;
  const kpp = btn.closest<HTMLElement>('[data-kpp]')?.dataset.kpp ?? '';
  const links = d.querySelector('#share-card-links')!;
  links.replaceChildren(
    ...shareLinks(text, url).map((l) => {
      const a = document.createElement('a');
      a.href = l.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.dataset.event = `share_${l.key}`;
      if (kpp) a.dataset.kpp = kpp;
      a.className = `tap flex items-center justify-center rounded-lg px-2 text-sm font-semibold ${BRAND_BTN[l.key]}`;
      a.textContent = l.label;
      return a;
    }),
  );
  const copyBtn = d.querySelector<HTMLButtonElement>('[data-share-copy]')!;
  copyBtn.onclick = async () => {
    const ok = await writeClipboard(message);
    flash(btn, ok);
    toast(ok ? 'Текст і посилання скопійовано ✓' : 'Не вдалося скопіювати');
    if (ok) d.close();
  };
  const nativeBtn = d.querySelector<HTMLButtonElement>('[data-share-native]')!;
  nativeBtn.hidden = typeof navigator.share !== 'function';
  nativeBtn.onclick = async () => {
    try {
      await navigator.share({ title, text, url });
      d.close();
    } catch {
      // AbortError (sheet closed) or unsupported data in an in-app WebView: the card stays open with the other options.
    }
  };
  if (!d.open) d.showModal();
}

let bound = false;
/** One delegated listener for every [data-share] button, including ones rendered later. */
export function initShare(): void {
  if (bound) return;
  bound = true;
  document.addEventListener('click', (e) => {
    const btn = (e.target as Element | null)?.closest<HTMLElement>('[data-share]');
    if (btn) share(btn);
  });
}

/** Button markup; the icon lives in [data-share-icon] so the click feedback can swap it. */
export const shareButtonInner = `<span data-share-icon class="flex">${SHARE_ICON}</span><span>Поділитися</span>`;
/** Same, icon-only below 420 px (drawer header on phones, so the checkpoint name keeps its room). */
export const shareButtonInnerCompact = `<span data-share-icon class="flex">${SHARE_ICON}</span><span class="max-[419px]:sr-only">Поділитися</span>`;
