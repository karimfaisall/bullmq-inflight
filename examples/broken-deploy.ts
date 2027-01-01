/**
 * A deploy that passes the type check and the tests, and still refunds the wrong amount.
 *
 *   npm install
 *   REDIS_URL=redis://localhost:6379 node examples/broken-deploy.ts
 *
 * Everything here is real: the tests run, the old code queues a job in Redis, and a BullMQ worker that
 * only has the new code picks it up. Then bullmq-inflight looks at the same change.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Queue, QueueEvents, Worker } from 'bullmq'

const PAYMENTS = `// Like many payment APIs: no amount means a full refund.
export function refund(orderId: number, amount?: number) {
  return \`order \${orderId}: refunded \${amount === undefined ? 'everything' : amount + ' EUR'}\`
}
`
const OLD = `import type { Job } from 'bullmq'
import { refund } from './payments.ts'

interface RefundJob {
  orderId: number
  amount: number
}

export async function refundWorker(job: Job<RefundJob>) {
  return refund(job.data.orderId, job.data.amount)
}
`
const NEW = OLD.replaceAll('amount', 'total')
const TEST = `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { refundWorker } from './refund.ts'

test('refunds part of an order', async () => {
  const job = { data: { orderId: 1042, total: 5 } } as Parameters<typeof refundWorker>[0]
  assert.equal(await refundWorker(job), 'order 1042: refunded 5 EUR')
})
`

const repo = path.resolve(import.meta.dirname, '..')
const shop = mkdtempSync(path.join(tmpdir(), 'shop-'))
const write = (name: string, text: string) => writeFileSync(path.join(shop, name), text)
const git = (...args: string[]) => execFileSync('git', ['-C', shop, ...args])
const indent = (text: string) => text.trim().replace(/^(?=.)/gm, '   ')

try {
  write('.gitignore', 'node_modules\n')
  write('package.json', '{ "type": "module" }\n')
  write('payments.ts', PAYMENTS)
  write('refund.ts', OLD)
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('-c', 'user.name=demo', '-c', 'user.email=demo@example.com', 'commit', '-qm', 'deployed')
  symlinkSync(path.join(repo, 'node_modules'), path.join(shop, 'node_modules'))
  write('refund.ts', NEW)
  write('refund.test.ts', TEST)

  console.log("1. 'amount' is renamed to 'total' in the refund job. Do the tests pass?\n")
  const tests = spawnSync('node', ['--test', '--test-reporter=spec'], { cwd: shop, encoding: 'utf8' })
  console.log(indent(tests.stdout.split('\n')[0]!))

  console.log('\n2. Deploy it while { orderId: 1042, amount: 5 } is waiting: a refund of 5 EUR.\n')
  console.log(`   ${await deployWhileAJobWaits()}  <- no exception, no retry, no alert`)

  console.log('\n3. What bullmq-inflight says before the merge:\n')
  const cli = path.join(repo, 'src/cli.ts')
  const env = { ...process.env, GITHUB_ACTIONS: '' } // in our own CI, don't mark the demo's error on the pull request
  const check = spawnSync('node', [cli, 'check', 'main'], { cwd: shop, encoding: 'utf8', env })
  console.log(indent(check.stdout))
  process.exitCode = check.status === 1 ? 0 : 1
} finally {
  rmSync(shop, { recursive: true })
}

async function deployWhileAJobWaits(): Promise<string> {
  const connection = { url: process.env.REDIS_URL ?? 'redis://localhost:6379', maxRetriesPerRequest: null }
  const queue = new Queue('inflight-demo', { connection })
  const events = new QueueEvents('inflight-demo', { connection })
  await events.waitUntilReady()
  const job = await queue.add('refund', { orderId: 1042, amount: 5 }) // the old code
  const { refundWorker } = await import(path.join(shop, 'refund.ts')) // the new code
  const worker = new Worker('inflight-demo', refundWorker, { connection })
  try {
    return await job.waitUntilFinished(events, 10_000)
  } finally {
    await Promise.all([worker.close(), events.close()])
    await queue.obliterate({ force: true })
    await queue.close()
  }
}
