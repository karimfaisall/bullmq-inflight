import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkChange, summary } from './project.ts'

const nestWorker = (data: string, queue = 'email') => `
import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq'
import type { Job } from 'bullmq'
interface Email ${data}
@Processor('${queue}')
export class EmailProcessor extends WorkerHost {
  async process(job: Job<Email>) { return job.data }
  @OnWorkerEvent('failed') onFailed(job: Job<Email>) {}
}`

test('NestJS processor', (t) => {
  const report = checkChange(
    t,
    { 'email.ts': nestWorker('{ to: string }') },
    { 'email.ts': nestWorker('{\n  to: string\n  locale: string\n}') },
  )
  assert.deepEqual(summary(report), ['error new-required-field queue "email"'])
  const [issue] = report.issues
  assert.deepEqual([issue?.file, issue?.line], ['email.ts', 6], 'points at the field, not the worker')
})

test('renaming a queue leaves its jobs behind, renaming a class does not', (t) => {
  const before = { 'email.ts': nestWorker('{ to: string }') }
  const queue = checkChange(t, before, { 'email.ts': nestWorker('{ to: string }', 'mail') })
  assert.deepEqual(summary(queue), ['warning job-removed queue "email"'])
  const renamed = nestWorker('{ to: string }').replace('EmailProcessor', 'MailProcessor')
  assert.deepEqual(summary(checkChange(t, before, { 'email.ts': renamed })), [])
})

test('plain worker, with the queue name in a constant', (t) => {
  const worker = (data: string) => `
    import { Worker } from 'bullmq'
    const QUEUES = { thumbnails: 'thumbnails' } as const
    new Worker<${data}>(QUEUES.thumbnails, async (job) => job.data)`
  const report = checkChange(t, { 'w.ts': worker('{ id: string }') }, { 'w.ts': worker('{ ownerId: string }') })
  assert.deepEqual(summary(report), ['error field-renamed queue "thumbnails"'])
})

test('own decorator that passes the data instead of the job', (t) => {
  const worker = (data: string) => `
    declare const Processor: any, Process: any
    @Processor('billing')
    export class SendInvoice { @Process(SendInvoice.name) handle(data: ${data}) {} }`
  const report = checkChange(t, { 'w.ts': worker('{ id: string }') }, { 'w.ts': worker('{ id: number }') })
  assert.deepEqual(summary(report), ['error type-changed job "SendInvoice"'])
})

test('Zod schema in another package, found through tsconfig paths', (t) => {
  const schema = (fields: string) => `import { z } from 'zod'; export const Email = z.object({ ${fields} })`
  const report = checkChange(
    t,
    {
      'tsconfig.json': '{ "compilerOptions": { "paths": { "@shared/*": ["./shared/*"] } } }',
      'shared/email.ts': schema('to: z.string()'),
      'worker.ts': `
        import type { Job } from 'bullmq'; import type { z } from 'zod'; import type { Email } from '@shared/email'
        export async function send(job: Job<z.infer<typeof Email>>) {}`,
    },
    { 'shared/email.ts': schema('to: z.string(), locale: z.string()') },
  )
  assert.deepEqual(summary(report), ['error new-required-field send'])
  assert.equal(report.issues[0]?.file, 'shared/email.ts')
})

test('map of job name to data', (t) => {
  const report = checkChange(
    t,
    { 'jobs.ts': "export type Jobs = { 'send': { to: string }; 'sync': {} }" },
    { 'jobs.ts': "export type Jobs = { 'send': { to: string; cc: string } }" },
    ['jobs.ts#Jobs.*'],
  )
  assert.deepEqual(summary(report), ['error new-required-field job "send"', 'warning job-removed job "sync"'])
})

test('union of jobs: says which one breaks and which one is gone', (t) => {
  const job = (name: string, data: string) => `{ name: '${name}'; data: ${data} }`
  const jobs = (...all: string[]) => `export type Job = ${all.join(' | ')}`
  const report = checkChange(
    t,
    { 'jobs.ts': jobs(job('send', '{}'), job('sync', '{}'), job('clean', '{}')) },
    { 'jobs.ts': jobs(job('send', '{}'), job('sync', '{ id: string }')) },
    ['jobs.ts#Job'],
  )
  assert.deepEqual(summary(report), [
    'error new-required-field Job (name: "sync")',
    'warning job-removed Job (name: "clean")',
  ])
})

test('a queue name that only exists at runtime is not reported as removed', (t) => {
  const worker = (name: string) =>
    `import { Worker } from 'bullmq'; export const start = (${name}: string) => new Worker<{}>(${name})`
  assert.deepEqual(summary(checkChange(t, { 'w.ts': worker('queue') }, { 'w.ts': worker('queueName') })), [])
})

test('deleted file', (t) => {
  const report = checkChange(t, { 'email.ts': nestWorker('{ to: string }') }, { 'email.ts': null })
  assert.deepEqual(summary(report), ['warning job-removed queue "email"'])
})

test('a comment silences one rule', (t) => {
  const withComment = (rule: string) =>
    checkChange(
      t,
      { 'email.ts': nestWorker('{ to: string }') },
      { 'email.ts': nestWorker(`{\n  to: string\n  // inflight: ignore[${rule}]\n  locale: string\n}`) },
    )
  assert.deepEqual(summary(withComment('new-required-field')), [])
  assert.equal(withComment('type-changed').issues.length, 1)
})

test('says which workers it could not check', (t) => {
  const worker = "import { Worker } from 'bullmq'; new Worker('resize', async (job) => job.data.width)"
  assert.deepEqual(checkChange(t, { 'w.ts': worker }, {}).unchecked, ['queue "resize"'])
})
