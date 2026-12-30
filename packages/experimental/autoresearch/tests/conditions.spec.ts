import { describe, expect, it } from 'vitest'
import { escapeHtml } from '../src/html.ts'
import { truncateTail } from '../src/runner.ts'

describe('experiment output formatting', () => {
  it.each([
    { value: undefined, text: '' },
    { value: null, text: '' },
    { value: false, text: 'false' },
    { value: 0, text: '0' },
    { value: Number.POSITIVE_INFINITY, text: 'Infinity' },
  ])('renders $value consistently in text and HTML', ({ value, text }) => {
    expect(truncateTail(value)).toBe(text)
    expect(escapeHtml(value)).toBe(text)
  })

  it('escapes structured output only for HTML', () => {
    const value = { result: '<ok>' }
    expect(truncateTail(value)).toBe('{"result":"<ok>"}')
    expect(escapeHtml(value)).toBe('{&quot;result&quot;:&quot;&lt;ok&gt;&quot;}')
  })

  it('keeps string line breaks before tail selection', () => {
    expect(truncateTail('first\n<&>', 1)).toBe('<&>')
    expect(escapeHtml('first\n<&>')).toBe('first\n&lt;&amp;&gt;')
  })
})
