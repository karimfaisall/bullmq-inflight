import path from 'node:path'
import ts from 'typescript'
import { isUnknown, mismatches, type Mismatch } from './compare.ts'
import { grep, readBase, repoRoot } from './git.ts'
import { findPayloads, WORKER_FILE, type Payload, type TypeRef } from './payloads.ts'
import { loadBothVersions, toBase } from './program.ts'

export interface Issue {
  rule: string
  /** An error breaks jobs that are already waiting. A warning depends on how you deploy. */
  severity: 'error' | 'warning'
  job: string
  message: string
  fix: string
  file: string
  line: number
}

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
    ...waiting.map((m) => ({ ...explainWaiting(m), job: job(m), ...locate(now, m) })),
    ...rolling.map((m) => ({
      rule: 'rolling-deploy',
      severity: 'warning' as const,
      job: job(m),
      message: `Workers still on the old code ${explainRolling(m)}.`,
      fix: 'Deploy the workers before the code that adds the jobs.',
      ...locate(now),
    })),
  ]
}

function explainWaiting(m: Mismatch): Pick<Issue, 'rule' | 'severity' | 'message' | 'fix'> {
  const severity = 'error'
  if (m.kind === 'value' && m.variant?.startsWith(`${m.path}: `)) return REMOVED // a whole kind of job is gone
  const field = m.path ? `\`${m.path}\`` : 'The data'
  switch (m.kind) {
    case 'missing': {
      if (!m.renamedFrom) {
        return {
          rule: 'new-required-field',
          severity,
          message: `${field} is new and required. Waiting jobs don't have it, so the worker reads undefined.`,
          fix: `Make ${field} optional and handle jobs without it. Require it in a later deploy.`,
        }
      }
      return {
        rule: 'field-renamed',
        severity,
        message: `${field} replaced \`${m.renamedFrom}\`. Waiting jobs only have the old name, so the worker reads undefined.`,
        fix: `Accept both names for one deploy, then drop \`${m.renamedFrom}\`.`,
      }
    }
    case 'optional':
      return {
        rule: 'became-required',
        severity,
        message: `${field} is now required. Waiting jobs may not have it.`,
        fix: `Keep ${field} optional until the old jobs are gone.`,
      }
    case 'value':
      return {
        rule: 'value-removed',
        severity,
        message: `${field} can no longer be ${m.from}. Waiting jobs may still have that value.`,
        fix: `Keep handling ${m.from} until the old jobs are gone.`,
      }
    case 'narrowed':
      return {
        rule: 'type-narrowed',
        severity: 'warning',
        message: `${field} was any ${m.from} and is now ${m.to}. Waiting jobs may have another value.`,
        fix: 'Fine if it only ever had these values. Otherwise keep handling the others.',
      }
    case 'type':
      return {
        rule: 'type-changed',
        severity,
        message: `${field} changed from ${m.from} to ${m.to}. Waiting jobs still have the old type.`,
        fix: 'Accept both types for one deploy, or use a new field or job name.',
      }
  }
}

function explainRolling(m: Mismatch): string {
  const field = m.path ? `\`${m.path}\`` : 'the data'
  switch (m.kind) {
    case 'missing':
      return `need ${field}, which new jobs don't have`
    case 'optional':
      return `need ${field}, which new jobs may leave out`
    case 'value':
      return `don't know ${m.from} as a value of ${field}`
    case 'narrowed':
    case 'type':
      return `expect ${field} to be ${m.to}, not ${m.from}`
  }
}

const REMOVED = {
  rule: 'job-removed',
  severity: 'warning' as const,
  message: 'The code that handles it is gone or has a new name. Waiting jobs still use the old one.',
  fix: 'Stop adding these jobs first. Remove the worker once the queue is empty.',
}

/** The changed field itself if it's in the project, so the message lands on the right line of a pull request. */
function locate(payload: Payload, mismatch?: Mismatch): { file: string; line: number } {
  const field = mismatch?.symbol?.declarations?.find((d) => !d.getSourceFile().fileName.includes('/node_modules/'))
  const node = field ?? payload.node
  const source = node.getSourceFile()
  return { file: source.fileName, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 }
}

/** `// inflight-ignore` on the reported line or the one above it. */
function isIgnored(program: ts.Program, issue: Issue): boolean {
  const lines = program.getSourceFile(issue.file)?.text.split('\n') ?? []
  return lines.slice(Math.max(0, issue.line - 2), issue.line).some((line) => line.includes('inflight-ignore'))
}

function sibling(field: string, name: string): string {
  return field.includes('.') ? `${field.slice(0, field.lastIndexOf('.'))}.${name}` : name
}

function parseTypeRef(cwd: string, text: string): TypeRef {
  const [, file, name, map] = /^(.+)#(\w+)(\.\*)?$/.exec(text) ?? []
  if (!file || !name) throw new Error(`--type should look like src/jobs.ts#JobData, not ${text}`)
  return { file: path.resolve(cwd, file), name, isMap: !!map }
}
