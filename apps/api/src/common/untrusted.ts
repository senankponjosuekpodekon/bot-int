/**
 * Fencing for content that is NOT authored by the tenant admin (visitor text, memories derived from it,
 * scraped pages, web-search results, product feeds). Such text is placed in the prompt as quoted DATA:
 * it is length-capped, stripped of control characters, and cannot forge the closing delimiter.
 * The matching rule lives in AGENT_SAFETY_RULES (chat.service.ts).
 */
export const UNTRUSTED_TAG = 'donnees_non_fiables';

export function fenceUntrusted(source: string, text: unknown, maxChars = 4000): string {
  let t = String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    // neutralise any attempt to open/close our delimiter (also with spaces or odd casing)
    .replace(new RegExp(`<\\s*/?\\s*${UNTRUSTED_TAG}[^>]*>?`, 'gi'), '[balise retirée]')
    .trim();
  if (t.length > maxChars) t = t.slice(0, maxChars) + '…';
  const safeSource = source.replace(/[^a-z0-9_:-]/gi, '');
  return `<${UNTRUSTED_TAG} source="${safeSource}">\n${t}\n</${UNTRUSTED_TAG}>`;
}
