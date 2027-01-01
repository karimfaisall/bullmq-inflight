import type { Mismatch } from './compare.ts'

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

type Explanation = Pick<Issue, 'rule' | 'severity' | 'message' | 'fix'>

export const REMOVED: Explanation = {
  rule: 'job-removed',
  severity: 'warning',
  message: 'The code that handles it is gone or has a new name. Waiting jobs still use the old one.',
  fix: 'Stop adding these jobs first. Remove the worker once the queue is empty.',
}

/** A waiting job, written by the old code, that the new code can't read. */
export function waitingJob(m: Mismatch): Explanation {
  if (m.kind === 'value' && m.variant?.startsWith(`${m.path}: `)) return REMOVED // a whole kind of job is gone
  const field = m.path ? `\`${m.path}\`` : 'The data'
  switch (m.kind) {
    case 'missing': {
      if (!m.renamedFrom) {
        return {
          rule: 'new-required-field',
          severity: 'error',
          message: `${field} is new and required. Waiting jobs don't have it, so the worker reads undefined.`,
          fix: `Make ${field} optional and handle jobs without it. Require it in a later deploy.`,
        }
      }
      return {
        rule: 'field-renamed',
        severity: 'error',
        message: `${field} replaced \`${m.renamedFrom}\`. Waiting jobs only have the old name, so the worker reads undefined.`,
        fix: `Accept both names for one deploy, then drop \`${m.renamedFrom}\`.`,
      }
    }
    case 'optional':
      return {
        rule: 'became-required',
        severity: 'error',
        message: `${field} is now required. Waiting jobs may not have it.`,
        fix: `Keep ${field} optional until the old jobs are gone.`,
      }
    case 'value':
      return {
        rule: 'value-removed',
        severity: 'error',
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
        severity: 'error',
        message: `${field} changed from ${m.from} to ${m.to}. Waiting jobs still have the old type.`,
        fix: 'Accept both types for one deploy, or use a new field or job name.',
      }
  }
}

/** The other way round: a new job that reaches a worker still on the old code. */
export function newJob(m: Mismatch): Explanation {
  return {
    rule: 'rolling-deploy',
    severity: 'warning',
    message: `Workers still on the old code ${problem(m)}.`,
    fix: 'Deploy the workers before the code that adds the jobs.',
  }
}

function problem(m: Mismatch): string {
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
