// «Копіювати GPS» buttons on checkpoint cards (drawer and checkpoint page).
// One delegated listener covers buttons rendered later via innerHTML.

const ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" d="M9 9h10v12H9zM5 15H4V3h11v1"/></svg>';

/** "48.312692, 22.331662": the form Google Maps, Waze and most navigators accept in their search box. */
export const coordsText = (lat: number, lon: number) => `${lat.toFixed(6)}, ${lon.toFixed(6)}`;

export function copyButtonHtml(lat: number, lon: number, cls: string): string {
  const text = coordsText(lat, lon);
  return `<button type="button" data-copy-coords="${text}" data-event="copy_coords" class="${cls}" aria-label="Копіювати GPS-координати ${text}">${ICON}<span data-copy-label class="whitespace-nowrap">Копіювати GPS</span></button>`;
}

export async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Older WebViews / non-secure contexts.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

let bound = false;
export function initCopyCoords(): void {
  if (bound) return;
  bound = true;
  document.addEventListener('click', async (e) => {
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('[data-copy-coords]');
    if (!btn) return;
    const label = btn.querySelector<HTMLElement>('[data-copy-label]');
    if (!label) return;
    const ok = await writeClipboard(btn.dataset.copyCoords!);
    label.textContent = ok ? 'Скопійовано ✓' : 'Не вдалося';
    btn.classList.toggle('text-emerald-700', ok);
    window.clearTimeout(Number(btn.dataset.copyTimer));
    btn.dataset.copyTimer = String(
      window.setTimeout(() => {
        label.textContent = 'Копіювати GPS';
        btn.classList.remove('text-emerald-700');
      }, 2000),
    );
  });
}
