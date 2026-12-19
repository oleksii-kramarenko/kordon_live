// Web3Forms lead form (/business). Honest states only: without PUBLIC_WEB3FORMS_KEY nothing is sent and the visitor
// is told so — never a fake «Заявку надіслано». External file (CSP: no inline scripts).
export function initLeadForm(formId: string, statusId: string): void {
  const form = document.getElementById(formId) as HTMLFormElement | null;
  const status = document.getElementById(statusId) as HTMLElement | null;
  if (!form || !status) return;

  // Preselect the format from a link: /business?format=corridor_banner
  const preset = new URL(location.href).searchParams.get('format');
  if (preset) form.querySelector<HTMLInputElement>(`input[name="format"][value="${CSS.escape(preset)}"]`)?.click();

  const show = (text: string, ok: boolean) => {
    status.textContent = text;
    status.className = `rounded-lg px-3 py-2 text-sm ${ok ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const data = new FormData(form);
    if (!data.get('access_key')) {
      show('Заявку не надіслано: онлайн-приймання заявок ще налаштовується. Спробуйте, будь ласка, пізніше.', false);
      return;
    }
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (button) button.disabled = true;
    try {
      const res = await fetch(form.action, { method: 'POST', body: data, headers: { Accept: 'application/json' } });
      const json = (await res.json().catch(() => ({}))) as { success?: boolean };
      if (!res.ok || !json.success) throw new Error(String(res.status));
      form.reset();
      show('Дякуємо! Заявку отримано, ми звʼяжемося з вами протягом робочого дня.', true);
    } catch {
      show('Не вдалося надіслати заявку. Перевірте зʼєднання та спробуйте ще раз.', false);
    } finally {
      if (button) button.disabled = false;
    }
  });
}
