# Kordon Live

Карта та довідник 43 діючих автомобільних пунктів пропуску України (PL, SK, HU, RO, MD) з окремими SEO-сторінками КПП і коридорів.

Стек: Astro (static) · TypeScript · Tailwind CSS · MapLibre GL JS + OpenFreeMap. Деплой: Vercel.

```bash
npm install
npm run dev
npm run build   # перевіряє дані та збирає сайт у dist/
```

Правила архітектури, дизайну та структура даних — у [CLAUDE.md](./CLAUDE.md).

## Змінні середовища

| Змінна | Призначення |
| --- | --- |
| `PUBLIC_WEB3FORMS_KEY` | Ключ [Web3Forms](https://web3forms.com) для форми заявок на `/advertise`. Задайте у Vercel → Settings → Environment Variables. Без ключа форма показує повідомлення, що приймання заявок налаштовується. |
