/**
 * Serialise one CSV cell safely.
 * - Neutralises spreadsheet formula injection: values coming from anonymous visitors
 *   (names, notes, survey answers) must never start a formula in Excel/Sheets.
 * - Always quotes and escapes double quotes.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
