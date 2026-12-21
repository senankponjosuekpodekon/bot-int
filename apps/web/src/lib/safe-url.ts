/** Returns the URL only when it is http(s); anything else (javascript:, data:, protocol-relative) becomes '#'. */
export function safeHttpUrl(url: unknown): string {
  if (typeof url !== 'string') return '#';
  const v = url.trim();
  if (!/^https?:\/\//i.test(v)) return '#';
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '#';
  } catch {
    return '#';
  }
}
