/**
 * Minimal HTML escaper for self-contained dashboard output.
 * @module @muou000/dsh-autoresearch/html
 */

/**
 * Escape text for safe interpolation into HTML text nodes and attributes.
 * @param value - arbitrary value converted to string.
 * @returns HTML-escaped string.
 */
export function escapeHtml(value: unknown): string {
  const raw = typeof value === 'string'
    ? value
    : value == null
      ? ''
      : typeof value === 'number' || typeof value === 'boolean'
        ? String(value)
        : JSON.stringify(value)
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
