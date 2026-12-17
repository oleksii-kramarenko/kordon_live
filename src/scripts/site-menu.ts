// Mobile header menu (< md): a <details> dropdown with the corridor links, so it works without JS.
// JS only adds: aria-expanded on the toggle, Escape / outside click / link click to close, focus back to the toggle.
export function initSiteMenu(): void {
  const menu = document.getElementById('site-menu') as HTMLDetailsElement | null;
  const toggle = document.getElementById('site-menu-toggle');
  if (!menu || !toggle) return;
  const sync = () => toggle.setAttribute('aria-expanded', String(menu.open));
  sync();
  menu.addEventListener('toggle', () => {
    sync();
    if (menu.open) menu.querySelector<HTMLElement>('#site-menu-panel a')?.focus({ preventScroll: true });
  });
  const close = (refocus: boolean) => {
    if (!menu.open) return;
    menu.open = false;
    if (refocus) toggle.focus({ preventScroll: true });
  };
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu.open) {
      e.stopPropagation();
      close(true);
    }
  });
  document.addEventListener('click', (e) => {
    if (menu.open && !menu.contains(e.target as Node)) close(false);
  });
}
