/**
 * Minimal HTML escaper for self-contained dashboard output.
 * @module @muou000/dsh-autoresearch/html
 */

/**
 * Format runner output and dashboard values before truncation or HTML escaping.
 * @param value - Text, scalar, or JSON data to display.
 * @returns Plain text, with missing values rendered as empty strings.
 */
export function formatOutput(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

/**
 * Escape text for safe interpolation into HTML text nodes and attributes.
 * @param value - arbitrary value converted to string.
 * @returns HTML-escaped string.
 */
export function escapeHtml(value: unknown): string {
  return formatOutput(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
