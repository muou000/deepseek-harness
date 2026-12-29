import { expect, it } from 'vitest'
import { TYPE_API } from '../src/api-catalog.ts'

it('keeps Session and research state and configuration separately discoverable', () => {
  const names = TYPE_API.map(entry => entry.name)
  expect(names).toEqual(expect.arrayContaining([
    'SessionState', 'SessionQueuedItem', 'SessionPendingInput', 'ResolvedConfig',
    'AutoresearchSessionState', 'AutoresearchResolvedConfig',
  ]))
})
