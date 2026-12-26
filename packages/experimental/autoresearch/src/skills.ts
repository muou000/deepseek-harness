/**
 * Bundled `autoresearch` and `autoresearch-hooks` skill provider registered on `ctx.skills`.
 * @module @muou000/dsh-autoresearch/skills
 */

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import {
  BUNDLED_SKILL_RANK,
  type SkillCandidate,
  type SkillDefinition,
  type SkillProvider,
} from '@deepseek-ai/dsh-skill'

const PROVIDER_NAME = 'autoresearch'
const INVOCATION = { modelInvocable: true, userInvocable: true } as const

interface BundledSkillSpec {
  readonly name: string
  readonly description: string
  readonly fileUrl: URL
  readonly baseDir: string
}

const SKILLS: readonly BundledSkillSpec[] = [
  {
    name: 'autoresearch',
    description: 'Run an autonomous metric-driven experiment loop in DeepSeek Harness: modify code, run benchmarks, keep improvements, revert regressions, and repeat using native autoresearch tools.',
    fileUrl: new URL('../skills/autoresearch/SKILL.md', import.meta.url),
    baseDir: fileURLToPath(new URL('../skills/autoresearch/', import.meta.url)),
  },
  {
    name: 'autoresearch-hooks',
    description: 'Author cross-platform iteration hooks (.auto/hooks/before.* and after.*) for the DeepSeek Harness autoresearch loop.',
    fileUrl: new URL('../skills/autoresearch-hooks/SKILL.md', import.meta.url),
    baseDir: fileURLToPath(new URL('../skills/autoresearch-hooks/', import.meta.url)),
  },
]

const CANDIDATES: readonly SkillCandidate[] = SKILLS.map(skill => ({
  name: skill.name,
  description: skill.description,
  invocation: INVOCATION,
  provider: PROVIDER_NAME,
  source: 'bundled',
  resourceBase: { kind: 'directory', path: skill.baseDir },
  rank: BUNDLED_SKILL_RANK,
  locator: skill,
}))

function stripFrontmatter(markdown: string): string {
  if (!markdown.startsWith('---\n')) return markdown
  const end = markdown.indexOf('\n---\n', 4)
  if (end < 0) return markdown
  return markdown.slice(end + 5).replace(/^\n+/, '')
}

const provider: SkillProvider = {
  name: PROVIDER_NAME,
  list: () => Promise.resolve([...CANDIDATES]),
  async get(candidate: SkillCandidate): Promise<SkillDefinition> {
    const spec = candidate.locator as BundledSkillSpec
    const raw = await readFile(spec.fileUrl, 'utf8')
    return {
      name: spec.name,
      description: spec.description,
      invocation: INVOCATION,
      provider: PROVIDER_NAME,
      source: 'bundled',
      resourceBase: { kind: 'directory', path: spec.baseDir },
      content: stripFrontmatter(raw),
    }
  },
}

/**
 * Register bundled autoresearch skills on `ctx.skills`.
 * @param ctx - plugin context providing `skills`.
 */
export function registerAutoresearchSkills(ctx: Context): void {
  ctx.skills.registerProvider(() => provider)
}
