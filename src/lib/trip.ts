// Country-specific wording for SEO texts, FAQ and the «Перед поїздкою» block (no prices, periods or fines on purpose:
// each country sets and changes them; the same rule as /guides/e-vinyetky-platni-dorohy-eu).
import type { Checkpoint, Corridor } from './schemas.ts';

export type CountryCode = Corridor['country_to'];

/** «на кордоні з Польщею» / «на кордоні зі Словаччиною» (preposition included). */
export const WITH_COUNTRY: Record<CountryCode, string> = { PL: 'з Польщею', SK: 'зі Словаччиною', HU: 'з Угорщиною', RO: 'з Румунією', MD: 'з Молдовою' };
/** «поїздка в Польщу». */
export const TO_COUNTRY: Record<CountryCode, string> = { PL: 'Польщу', SK: 'Словаччину', HU: 'Угорщину', RO: 'Румунію', MD: 'Молдову' };
/** «дороги Польщі». */
export const OF_COUNTRY: Record<CountryCode, string> = { PL: 'Польщі', SK: 'Словаччини', HU: 'Угорщини', RO: 'Румунії', MD: 'Молдови' };

/** One line on road tolls after the border (short form of the e-vignettes guide). */
export const ROAD_TOLL_NOTE: Record<CountryCode, string> = {
  PL: 'віньєтки немає, платні окремі ділянки автомагістралей (частина — через e-TOLL)',
  SK: 'для автомагістралей і швидкісних доріг потрібна електронна віньєтка (eznamka)',
  HU: 'для платних автомагістралей потрібна електронна віньєтка (e-matrica)',
  RO: 'електронна віньєтка (rovinietă) потрібна для національних доріг, деякі мости оплачуються окремо',
  MD: 'для авто з іноземною реєстрацією потрібна електронна віньєтка',
};

/** Guides a checkpoint page links to (slugs from src/lib/guides.ts). */
export const TRIP_GUIDES = {
  greenCard: 'zelena-kartka-dlya-vyizdu-za-kordon',
  vignettes: 'e-vinyetky-platni-dorohy-eu',
  documents: 'dokumenty-dlya-peretynu-kordonu-avto',
  echerha: 'echerha-yak-zapysatysya',
  avoidQueues: 'yak-obyikhaty-chergy-na-kordoni',
} as const;

/** «легкові, вантажні та автобуси» for the vehicle types a checkpoint serves (pedestrians left out). */
export function vehicleWords(v: Checkpoint['vehicles']): string[] {
  return [v.car && 'легкові', (v.truck_under_7_5t || v.truck_over_7_5t) && 'вантажні', v.bus && 'автобуси'].filter(Boolean) as string[];
}

/** «легкових, вантажних та автобусів». */
export function vehicleWordsGen(v: Checkpoint['vehicles']): string[] {
  return [v.car && 'легкових', (v.truck_under_7_5t || v.truck_over_7_5t) && 'вантажних', v.bus && 'автобусів'].filter(Boolean) as string[];
}

/** ['a','b','c'] → «a, b та c». */
export const joinUa = (words: string[], and = 'та') =>
  words.length > 1 ? `${words.slice(0, -1).join(', ')} ${and} ${words.at(-1)}` : (words[0] ?? '');
