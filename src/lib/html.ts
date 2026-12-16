// HTML escaping for strings that end up in innerHTML / set:html. Every text that is not a literal of this
// codebase (live_status.json, partners.json, checkpoints.json) goes through esc() before it is put into markup.
const MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (ch) => MAP[ch]!);

/** `rel` for every external link that opens in a new tab. */
export const EXT_REL = 'noopener noreferrer';
