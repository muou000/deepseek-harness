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
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
