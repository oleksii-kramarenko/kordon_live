// Checkpoints where the Ukrainian electronic queue (єЧерга, echerha.gov.ua) operates, and the vehicle types it
// covers there. Taken from the lanes that echerha.gov.ua/workload published on 16.12.2026 (the same data
// scripts/fetch_queues.py reads), incl. scheduled-bus lanes «Автобуси (за розкладом)»: trucks at most
// crossings, buses at some, cars only at Reni.
// When єЧерга adds a crossing, add its slug here (it then gets the «Перевірити / Записатися в єЧергу» button).
import type { VehicleType } from './status.ts';

export const ECHERHA_URL = 'https://echerha.gov.ua/';

export const ECHERHA_CHECKPOINTS: Record<string, VehicleType[]> = {
  'yahodyn-dorohusk': ['truck'],
  'ustyluh-zosin': ['truck', 'bus'],
  'uhryniv-dolhobyczow': ['truck'],
  'rava-ruska-hrebenne': ['truck'],
  'hrushiv-budomierz': ['truck'],
  'krakivets-korczowa': ['truck', 'bus'],
  'shehyni-medyka': ['truck'],
  'smilnytsia-kroscienko': ['truck'],
  'malyi-bereznyi-ubla': ['truck'],
  'uzhhorod-vysne-nemecke': ['truck', 'bus'],
  'chop-zahony': ['truck'],
  'luzhanka-beregsurany': ['truck'],
  'diakove-halmeu': ['truck'],
  'krasnoilsk-vicovu-de-sus': ['truck'],
  'porubne-siret': ['truck'],
  'diakivtsi-racovat': ['truck'],
  'mamalyha-criva': ['truck'],
  'rossoshany-briceni': ['truck'],
  'sokyriany-ocnita': ['truck'],
  'mohyliv-podilskyi-otaci': ['truck'],
  'maiaky-udobne-palanca': ['truck', 'bus'],
  'starokozache-tudora': ['truck'],
  'serpneve-basarabeasca': ['truck'],
  'maloiaroslavets-pershyi-ceadir-lunga': ['truck', 'bus'],
  'novi-troiany-ceadir-lunga': ['truck'],
  'tabaky-mirnoe': ['truck', 'bus'],
  'vynohradivka-vulcanesti': ['truck'],
  'reni-giurgiulesti': ['truck', 'car'],
};

const GENITIVE: Record<VehicleType, string> = { truck: 'вантажівок', bus: 'автобусів', car: 'легкових авто' };

/** «вантажівок і автобусів» for the slug, or null when єЧерга does not operate at this checkpoint. */
export function echerhaFor(slug: string): string | null {
  const types = ECHERHA_CHECKPOINTS[slug];
  if (!types?.length) return null;
  const words = types.map((t) => GENITIVE[t]);
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} і ${words.at(-1)}` : words[0];
}
