// Partner (CPA) buttons shown in block 4 of a checkpoint card.
// TODO(monetization): replace the URLs with affiliate links once partner programmes are signed.
// Until then they point to official services. Keep `rel="sponsored"` and the visible «Партнерський сервіс» note.
import type { Corridor } from './schemas.ts';

type CountryTo = Corridor['country_to'];

export const GREEN_CARD = {
  label: 'Оформити Зелену картку',
  href: 'https://mtsbu.ua/',
};

export const VIGNETTE: Record<CountryTo, { label: string; href: string }> = {
  PL: { label: 'e-TOLL: платні дороги Польщі', href: 'https://etoll.gov.pl/' },
  SK: { label: 'Е-віньєтка Словаччини', href: 'https://eznamka.sk/' },
  HU: { label: 'Е-віньєтка Угорщини', href: 'https://ematrica.nemzetiutdij.hu/' },
  RO: { label: 'Е-віньєтка Румунії (rovinietă)', href: 'https://www.erovinieta.ro/' },
  MD: { label: 'Е-віньєтка Молдови', href: 'https://evinieta.gov.md/' },
};

/** Ad categories for the advertiser form and the «Сервіси поруч» slot. */
export const AD_CATEGORIES = ['Паркінг', 'СТО', 'Страхування', 'Брокер', 'Готель', 'Інше'] as const;
