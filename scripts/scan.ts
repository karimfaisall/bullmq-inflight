/**
 * Runs the check over the git history of a real project: each commit against the one before it.
 *
 *   git clone --shallow-since=2025-01-01 https://github.com/immich-app/immich /tmp/immich
 *   node scripts/scan.ts immich /tmp/immich > immich.json
 *
 * The optional third and fourth arguments split the work (`0/4`) and set a start date.
 * It checks out every commit in that clone, so don't point it at a folder you work in.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { check } from '../src/check.ts'
import type { Issue } from '../src/rules.ts'

interface Project {
  /** Where the project declares its job data. Other commits are skipped. */
  paths: string[]
  /** For projects that wrap BullMQ in their own code: the files and the names of the types to compare. */
  types?: { files: string[]; names: RegExp; isMap?: boolean }
}

const PROJECTS: Record<string, Project> = {
  activepieces: {
    paths: ['*job-data.ts'],
    types: {
      files: [
        'packages/core/execution/src/lib/workers/job-data.ts',
        'packages/shared/src/lib/automation/workers/job-data.ts',
        'packages/shared/src/lib/workers/job-data.ts',
      ],
      names: /^JobData$/,
    },
  },
  docmost: { paths: ['*queue.interface.ts', '*.processor.ts'] },
  formbricks: {
    paths: ['packages/jobs/src/types.ts'],
    types: { files: ['packages/jobs/src/types.ts'], names: /^T\w+JobData$/ },
  },
  immich: { paths: ['server/src/types.ts'], types: { files: ['server/src/types.ts'], names: /^JobItem$/ } },
  langfuse: {
    paths: ['packages/shared/src/server/queues.ts'],
    types: { files: ['packages/shared/src/server/queues.ts'], names: /^TQueueJobTypes$/, isMap: true },
  },
  misskey: { paths: ['packages/backend/src/queue'] },
  novu: {
    paths: ['libs/application-generic/src/dtos/*job*'],
    types: {
      files: ['process-subscriber', 'standard', 'web-sockets', 'workflow', 'inbound-parse'].map(
        (name) => `libs/application-generic/src/dtos/${name}-job.dto.ts`,
      ),
      names: /DataDto$/,
    },
  },
  twenty: { paths: ['*.job.ts', '*job-data*'] },
}

const [name = '', dir = '', shard = '0/1', since = '2025-01-01'] = process.argv.slice(2)
const project = PROJECTS[name]
if (!project) throw new Error(`Unknown project. Known: ${Object.keys(PROJECTS).join(', ')}`)
const [index, shards] = shard.split('/').map(Number) as [number, number]

const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30 })
const format = '--format=%H%x09%P%x09%cs%x09%s'
const log = git('log', '--first-parent', `--since=${since}`, format, 'origin/HEAD', '--', ...project.paths)
const commits = log
  .trim()
  .split('\n')
  .filter((_, i) => i % shards === index)

const issues: (Issue & { commit: string; date: string; subject: string })[] = []
const failed: string[] = []
let checked = 0
for (const line of commits) {
  const [commit = '', parents, date = '', subject = ''] = line.split('\t')
  if (!parents) continue // the edge of a shallow clone
  git('checkout', '-qf', commit)
  try {
    const report = check(dir, 'HEAD^', typeRefs(project))
    issues.push(...report.issues.map((issue) => ({ ...issue, commit, date, subject })))
    checked++
  } catch (error) {
    failed.push(`${commit} ${String(error).split('\n')[0]}`)
  }
}
console.log(JSON.stringify({ name, checked, failed, issues }, null, 1))

/** The types as `--type` takes them, for the files and names that exist in the commit that is checked out. */
function typeRefs({ types }: Project): string[] {
  if (!types) return []
  return types.files
    .map((name) => path.join(dir, name))
    .filter((file) => existsSync(file))
    .flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/^export (?:type|interface|class) (\w+)/gm)]
        .map(([, name]) => name!)
        .filter((name) => types.names.test(name))
        .map((name) => `${file}#${name}${types.isMap ? '.*' : ''}`),
    )
}
