import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TestContext } from 'node:test'
import { check, type Report } from '../src/check.ts'

type Files = Record<string, string | null>

/** Commits `before`, writes `after` on top without committing, and checks it. `null` deletes a file. */
export function checkChange(t: TestContext, before: Files, after: Files, types?: string[]): Report {
  const dir = mkdtempSync(path.join(tmpdir(), 'inflight-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args])
  const write = (files: Files) => {
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(dir, name)
      mkdirSync(path.dirname(file), { recursive: true })
      if (text === null) rmSync(file)
      else writeFileSync(file, text)
    }
  }
  git('init', '-q', '-b', 'main')
  write({ '.gitignore': 'node_modules', ...before })
  git('add', '.')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'before')
  symlinkSync(path.resolve(import.meta.dirname, '../node_modules'), path.join(dir, 'node_modules'))
  write(after)
  return check(dir, 'main', types)
}

/** A short form of the issues, to compare with in tests. */
export const summary = (report: Report): string[] => report.issues.map((i) => `${i.severity} ${i.rule} ${i.job}`)
