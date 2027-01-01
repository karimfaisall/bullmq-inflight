import path from 'node:path'
import ts from 'typescript'
import { isUnknown, mismatches, type Mismatch } from './compare.ts'
import { grep, readBase, repoRoot } from './git.ts'
import { findPayloads, WORKER_FILE, type Payload, type TypeRef } from './payloads.ts'
import { loadBothVersions, toBase } from './program.ts'
import { newJob, REMOVED, waitingJob, type Issue } from './rules.ts'

export interface Report {
  base: string
  issues: Issue[]
  /** What was compared: workers, and types given with --type. */
  checked: string[]
  /** Workers whose data is `any` or `unknown`, so there is nothing to compare. */
  unchecked: string[]
}

export function check(cwd: string, ref: string, types: string[] = []): Report {
  const root = repoRoot(cwd)
  const base = readBase(root, ref)
  const refs = types.map((type) => parseTypeRef(cwd, type))
  const typeFiles = refs.map((r) => r.file)
  // Types given by hand replace the search: a project that wraps BullMQ has few typed workers to find.
  const oldFiles = refs.length > 0 ? typeFiles : grep(root, WORKER_FILE, base.commit)
  const newFiles = refs.length > 0 ? typeFiles : grep(root, WORKER_FILE)

  const program = loadBothVersions(root, base, oldFiles, newFiles)
  const oldRefs = refs.map((r) => ({ ...r, file: toBase(r.file) }))
  const before = findPayloads(program, oldFiles.map(toBase), oldRefs)
  const after = new Map(findPayloads(program, newFiles, refs).map((p) => [p.id, p]))

  const issues: Issue[] = []
  for (const old of before) {
    const now = after.get(old.id)
    if (now) issues.push(...comparePayloads(program.getTypeChecker(), old, now))
    else if (old.isStoredName) issues.push({ ...REMOVED, job: old.label, ...locate(old) })
  }
  const payloads = [...after.values()]
  return {
    base: base.commit,
    issues: issues
      .filter((issue) => !isIgnored(program, issue))
      .map((issue) => ({ ...issue, file: path.relative(root, issue.file.replace(toBase(''), '')) }))
      .sort((a, b) => a.severity.localeCompare(b.severity) || a.file.localeCompare(b.file) || a.line - b.line),
    checked: payloads.filter((p) => !isUnknown(p.type)).map((p) => p.label),
    unchecked: payloads.filter((p) => p.isWorker && isUnknown(p.type)).map((p) => p.label),
  }
}

function comparePayloads(checker: ts.TypeChecker, old: Payload, now: Payload): Issue[] {
  // Jobs written by the old code, read by the new code.
  const waiting = mismatches(checker, old.type, now.type)
  const reported = new Set(waiting.flatMap((m) => [m.path, m.renamedFrom && sibling(m.path, m.renamedFrom)]))
  const job = (m: Mismatch) => (m.variant ? `${now.label} (${m.variant})` : now.label)
  // The other way round: during a rolling deploy, workers that still run the old code get new jobs.
  const rolling = mismatches(checker, now.type, old.type).filter((m) => !reported.has(m.path))
  return [
    ...waiting.map((m) => ({ ...waitingJob(m), job: job(m), ...locate(now, m) })),
    ...rolling.map((m) => ({ ...newJob(m), job: job(m), ...locate(now) })),
  ]
}

/** The changed field itself if it's in the project, so the message lands on the right line of a pull request. */
function locate(payload: Payload, mismatch?: Mismatch): { file: string; line: number } {
  const field = mismatch?.symbol?.declarations?.find((d) => !d.getSourceFile().fileName.includes('/node_modules/'))
  const node = field ?? payload.node
  const source = node.getSourceFile()
  return { file: source.fileName, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 }
}

/** `// inflight: ignore[rule]` on the reported line or the one above it. */
function isIgnored(program: ts.Program, issue: Issue): boolean {
  const lines = program.getSourceFile(issue.file)?.text.split('\n') ?? []
  const comment = `inflight: ignore[${issue.rule}]`
  return lines.slice(Math.max(0, issue.line - 2), issue.line).some((line) => line.includes(comment))
}

function sibling(field: string, name: string): string {
  return field.includes('.') ? `${field.slice(0, field.lastIndexOf('.'))}.${name}` : name
}

function parseTypeRef(cwd: string, text: string): TypeRef {
  const [, file, name, map] = /^(.+)#(\w+)(\.\*)?$/.exec(text) ?? []
  if (!file || !name) throw new Error(`--type should look like src/jobs.ts#JobData, not ${text}`)
  return { file: path.resolve(cwd, file), name, isMap: !!map }
}
