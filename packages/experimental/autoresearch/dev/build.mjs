/** Build the linked desktop bundle, or emit a checked replacement to stdout. */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'vite'
import { implementationArgs, resolveCommandCompiler } from '../../../../scripts/typescript-compiler.ts'

const compiler = resolveCommandCompiler()
const source = resolve(import.meta.dirname, '..')
process.chdir(source)
const target = resolve(source, '../../../.artifacts/dsh-autoresearch/dev')
const manifest = JSON.parse(readFileSync(resolve(source, 'package.json'), 'utf8'))
mkdirSync(resolve(target, 'lib'), { recursive: true })
execFileSync(process.execPath, implementationArgs(compiler, [
  '-p', source, '--noEmit', '--tsBuildInfoFile', resolve(target, 'check.tsbuildinfo'),
]), { stdio: ['ignore', 2, 2] })

const result = await build({
  root: source, configFile: false, envFile: false, publicDir: false, logLevel: 'error',
  build: {
    ssr: resolve(source, 'src/index.ts'), target: 'node24', write: false, minify: false,
    rolldownOptions: { external: Object.keys(manifest.peerDependencies), output: { codeSplitting: false } },
  },
})
const [{ output }] = [result].flat()
if (output.length !== 1 || output[0].type !== 'chunk') throw new Error('Expected a single Host module')
const code = output[0].code
if (process.argv.includes('--emit')) {
  process.stdout.write(code)
} else {
  const name = '@local/dsh-autoresearch'
  // Resolve pnpm's relative links before creating Windows junctions outside the workspace package.
  const peers = Object.keys(manifest.peerDependencies).map(name => `node_modules/${name}`)
  for (const dir of ['skills', 'locale', ...peers]) {
    const link = resolve(target, peers.includes(dir) ? 'lib' : '.', dir)
    const original = realpathSync(resolve(source, dir))
    mkdirSync(resolve(link, '..'), { recursive: true })
    if (!existsSync(link)) symlinkSync(original, link, 'junction')
    if (realpathSync(link) !== realpathSync(original)) throw new Error(`Unexpected link: ${link}`)
  }
  const save = (file, value) => writeFileSync(resolve(target, file), value)
  copyFileSync(resolve(source, 'icon.svg'), resolve(target, 'icon.svg'))
  save('package.json', JSON.stringify({
    name, version: manifest.version, description: 'Autoresearch (local development)', private: true,
    type: 'module', main: './lib/index.js', icon: './icon.svg', license: manifest.license,
    exports: { '.': './lib/index.js', './watch': './watch.js', './package.json': './package.json',
      './cordis.patch.yml': './cordis.patch.yml', './locale/*.json': './locale/*.json' },
    engines: { dsh: `^${manifest.version}` }, dsh: { bundle: { patch: './cordis.patch.yml' } },
  }, null, 2) + '\n')
  save('cordis.patch.yml', ['- insert:', '    - id: autoresearch-local', `      name: '${name}'`,
    '    - id: autoresearch-watch', `      name: '${name}/watch'`, ''].join('\n'))
  const settings = { node: process.execPath, source, target }
  save('watch.js', `const settings = ${JSON.stringify(settings)}\n` + readFileSync(resolve(source, 'dev/watch.mjs'), 'utf8'))
  save('lib/index.js', code)
  console.log(target)
}
