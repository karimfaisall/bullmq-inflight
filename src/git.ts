import { execFileSync, spawnSync } from 'node:child_process'
import path from 'node:path'

const TYPESCRIPT = ['*.ts', '*.tsx', '*.mts', '*.cts']

/** What the code looked like at `commit`, described as its differences from the files on disk. */
export interface Base {
  commit: string
  /** Old content by absolute path, or `null` if the file didn't exist. Any file not listed here is unchanged. */
  changed: Map<string, () => string | null>
}

export function repoRoot(cwd: string): string {
  return git(cwd, 'rev-parse', '--show-toplevel').trim()
}

export function readBase(root: string, ref: string): Base {
  // Compare with where this branch started, so changes that landed on main since then aren't blamed on it.
  const commit = git(root, 'merge-base', ref, 'HEAD').trim()
  const changed = new Map<string, () => string | null>()
  const diff = git(root, 'diff', '--no-renames', '--name-status', '-z', commit, '--', ...TYPESCRIPT)
  const fields = diff.split('\0')
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const file = fields[i + 1]!
    let content: string | null | undefined = fields[i] === 'A' ? null : undefined
    changed.set(path.join(root, file), () => {
      if (content === undefined) content = git(root, 'show', `${commit}:${file}`)
      return content
    })
  }
  return { commit, changed }
}

/** Files that match a regular expression, on disk or, with `commit`, as they were then. */
export function grep(root: string, pattern: string, commit?: string): string[] {
  const where = commit ? ['-e', pattern, commit] : ['--untracked', '-e', pattern]
  const args = ['grep', '-lzE', ...where, '--', ...TYPESCRIPT]
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 2 ** 30 })
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr.trim()) // 1 means "no match"
  return result.stdout
    .split('\0')
    .filter(Boolean)
    .map((file) => path.join(root, commit ? file.slice(commit.length + 1) : file))
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 2 ** 30,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}
