/** Checks the predictions against BullMQ itself: an old job, in a real Redis, run by the new code. */
import assert from 'node:assert/strict'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { Queue, QueueEvents, Worker } from 'bullmq'
import { checkChange } from './project.ts'

const url = process.env.REDIS_URL
const handler = (data: string, body: string) => `
import type { Job } from 'bullmq'
export default async function handle(job: Job<${data}>) { const data = job.data; return ${body} }`

interface Case {
  name: string
  before: string
  after: string
  waiting: object
  newCode: string
  result: string
  rules: string[]
}

const cases: Case[] = [
  {
    name: 'a renamed field completes with wrong data and no error',
    before: '{ amount: number }',
    after: '{ total: number }',
    waiting: { amount: 50 },
    newCode: '`refunded ${data.total} EUR`',
    result: 'refunded undefined EUR',
    rules: ['field-renamed'],
  },
  {
    name: 'a field that moved into an object crashes',
    before: '{ email: string }',
    after: '{ user: { email: string } }',
    waiting: { email: 'a@example.com' },
    newCode: 'data.user.email',
    result: "Cannot read properties of undefined (reading 'email')",
    rules: ['new-required-field'],
  },
  {
    name: 'a new optional field is safe',
    before: '{ to: string }',
    after: '{ to: string; locale?: string }',
    waiting: { to: 'a' },
    newCode: "`${data.to} ${data.locale ?? 'en'}`",
    result: 'a en',
    rules: [],
  },
  {
    name: 'a Date is a string once it has been through Redis',
    before: '{ at: Date }',
    after: '{ at: string }',
    waiting: { at: new Date(0) },
    newCode: 'typeof data.at',
    result: 'string',
    rules: [],
  },
]

for (const { name, before, after, waiting, newCode, result, rules } of cases) {
  test(name, { skip: !url && 'set REDIS_URL to run this' }, async (t) => {
    const source = handler(after, newCode)
    const report = checkChange(t, { 'w.ts': handler(before, 'null') }, { 'w.ts': source })
    assert.deepEqual(
      report.issues.filter((i) => i.severity === 'error').map((i) => i.rule),
      rules,
    )

    const connection = { url: url!, maxRetriesPerRequest: null }
    const queue = new Queue('inflight-test', { connection })
    const events = new QueueEvents('inflight-test', { connection })
    await events.waitUntilReady()
    const job = await queue.add('old-job', waiting) // the old code adds it, then the deploy happens
    const module = await import(`data:text/javascript,${encodeURIComponent(stripTypeScriptTypes(source))}`)
    const worker = new Worker('inflight-test', module.default, { connection })
    t.after(async () => {
      await Promise.all([worker.close(), events.close()])
      await queue.obliterate({ force: true })
      await queue.close()
    })
    assert.equal(await job.waitUntilFinished(events, 10_000).catch((error: Error) => error.message), result)
  })
}
