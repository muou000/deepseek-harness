/** Development-only companion. The generator embeds the selected checkout and Node executable. */
import { execFile } from 'node:child_process'
import { readFileSync, renameSync, watch, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

export const name = 'autoresearch-watch'
export const inject = ['hmr']

export async function apply(ctx) {
  const { node, source, target } = settings
  const entry = join(target, 'lib/index.js')
  const report = (state, message = '') => {
    try {
      writeFileSync(join(target, 'status.json'), JSON.stringify({ state, message, time: new Date() }, null, 2))
    } catch (error) {
      ctx.logger.warn(error)
    }
    if (state === 'error') ctx.logger.warn(message)
  }
  const publish = code => {
    writeFileSync(entry + '.next', code)
    renameSync(entry + '.next', entry)
  }
  const signal = join(target, 'revision')
  let candidate
  const controller = new AbortController()
  let timer
  let running = false
  let dirty = false
  const update = async () => {
    if (running || controller.signal.aborted) return
    running = true
    dirty = false
    try {
      report('building')
      const { stdout } = await promisify(execFile)(node, [join(source, 'dev/build.mjs'), '--emit'], {
        cwd: source, windowsHide: true, signal: controller.signal, maxBuffer: 16 * 1024 * 1024,
      })
      if (dirty || controller.signal.aborted) return
      candidate = stdout
      writeFileSync(signal, String(Date.now()))
    } catch (error) {
      if (!controller.signal.aborted) report('error', error.message)
    } finally {
      running = false
      if (dirty) schedule()
    }
  }
  const stop = await ctx.hmr.watchConfig(signal, async () => {
    const stdout = candidate
    candidate = undefined
    if (!stdout) return
    try {
      if (dirty || controller.signal.aborted) return
      const previous = readFileSync(entry, 'utf8')
      const before = ctx.get('autoresearch')
      if (!before) throw new Error('Autoresearch is not active')
      if (previous === stdout) return report('ready')
      publish(stdout)
      try {
        const result = await ctx.hmr.reconcileProfile(['include:autoresearch-local'])
        const after = ctx.get('autoresearch')
        if (!after || before === after) throw new Error(`Service not replaced: ${JSON.stringify(result)}`)
      } catch (error) {
        publish(previous)
        await ctx.hmr.reconcileProfile(['include:autoresearch-local'])
        throw error
      }
      report('reloaded')
    } catch (error) {
      report('error', error.message)
    }
  })
  ctx.effect(() => stop)
  function schedule() {
    if (controller.signal.aborted) return
    candidate = undefined
    dirty = true
    clearTimeout(timer)
    timer = setTimeout(update, 500)
  }
  const watcher = watch(join(source, 'src'), { recursive: true }, schedule)
  watcher.on('error', error => report('error', error.message))
  schedule()
  ctx.effect(() => () => {
    controller.abort()
    clearTimeout(timer)
    watcher.close()
  })
}
