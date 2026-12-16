// Click analytics: every element with data-event="…" sends a Vercel Analytics custom event
// (`track`, see https://vercel.com/docs/analytics/custom-events) with the checkpoint and partner it belongs to.
// Partner buttons (click_affiliate / click_partner) carry data-partner and data-kpp, so conversions can be
// compared per checkpoint before a partner dashboard exists. Nothing is sent outside Vercel deployments.
import { track } from '@vercel/analytics';

type Props = Record<string, string>;

function propsOf(el: HTMLElement): Props {
  const props: Props = {};
  const kpp = el.dataset.kpp ?? el.closest<HTMLElement>('[data-kpp]')?.dataset.kpp;
  if (kpp) props.kpp = kpp.slice(0, 80);
  if (el.dataset.partner) props.partner = el.dataset.partner.slice(0, 80);
  return props;
}

function onClick(e: MouseEvent): void {
  // Left click, or middle click (auxclick) that opens a link in a new tab.
  if (e.type === 'auxclick' && e.button !== 1) return;
  const el = (e.target as Element | null)?.closest<HTMLElement>('[data-event]');
  const name = el?.dataset.event;
  if (!el || !name || !/^[a-z0-9_]{2,40}$/.test(name)) return;
  try {
    track(name, propsOf(el));
  } catch {
    // Analytics must never break a link.
  }
}

export function initClickTracking(): void {
  document.addEventListener('click', onClick, { capture: true });
  document.addEventListener('auxclick', onClick, { capture: true });
}
