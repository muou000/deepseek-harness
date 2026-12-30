/** The SDK routes only built-in commands, so the fixture uses the native command service. */
export const name = 'snapshot-autoresearch-status'
export const inject = ['commands', 'autoresearch']

/** @param {import('@deepseek-ai/cordis').Context} ctx - Composed runtime services. */
export function apply(ctx) {
  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    if (turn !== 1) return
    const command = await ctx.commands.execute(agent, '/autoresearch status', [], signal)
    if (command?.result.kind !== 'success') throw new Error('Autoresearch status command did not succeed')
  })
}
