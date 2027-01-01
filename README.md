# bullmq-inflight

**TypeScript is happy, your tests pass, and the deploy still breaks the jobs already waiting in the queue.**

Your code only knows the new version of a job. Redis still holds jobs written by the old version, and new workers pick
them up right after a deploy. Often nothing even crashes: the worker reads `undefined`, and BullMQ marks the job as
completed.

`bullmq-inflight` compares your branch with what is deployed and tells you before you merge.

```diff
 @Processor('refunds')
 export class RefundProcessor extends WorkerHost {
-  async process(job: Job<{ orderId: string; amount: number }>) {
+  async process(job: Job<{ orderId: string; total: number }>) {
```

```text
ERROR  queue "refunds"  field-renamed
  src/refund.processor.ts:6
  `total` replaced `amount`. Waiting jobs only have the old name, so the worker reads undefined.
  Fix: Accept both names for one deploy, then drop `amount`.
```

## Try it

In any git repo that uses BullMQ and TypeScript, with its packages installed:

```bash
npx bullmq-inflight check main    # or whichever branch, tag or commit is deployed
```

It never runs your code.

## Use it on every pull request

```yaml
on: pull_request
permissions:
  contents: read
jobs:
  queue-safety:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # needed to compare with the base branch
      - uses: actions/setup-node@v7
        with:
          node-version: 24
      - run: npm ci
      - run: npx bullmq-inflight check origin/${{ github.base_ref }}
```

Problems show up on the changed line in the pull request.

## What it understands

- **NestJS**: `@Processor` classes, including queue names from constants and enums.
- **Plain BullMQ**: `new Worker<Data>(...)` and any function that takes a `Job<Data>`.
- **Zod** and any other library that gives you a TypeScript type.
- **Your own wrapper around BullMQ**: point it at the type that describes your jobs.

  ```bash
  npx bullmq-inflight check main --type 'src/queues.ts#JobData'   # one type or a union
  npx bullmq-inflight check main --type 'src/queues.ts#Jobs.*'    # a map of job name to data
  ```

## Does this happen in real projects?

Yes. In **614 commits** that touched job data in 8 open-source projects, including Langfuse, Novu, Immich and Twenty, it
reported errors in **20 commits**. I read the code of all 20, and **13** had nothing in place for jobs that were already
waiting. [See every one](docs/scan.md), and why that doesn't mean there was an outage.

One was in Novu, where a commit made `contextKeys` required in a web socket job. 24 days later the maintainers merged
["fix(ws): contextKeys undefined"](https://github.com/novuhq/novu/commit/d5446dd493953cbd60db261e96b33fcbd78585dc), which
makes the worker accept jobs without it again.

## Good to know

- Errors break jobs that are already waiting. Warnings depend on how you deploy, for example new jobs that reach a worker
  still on the old code.
- It checks types, not meaning. Changing `amount` from euros to cents looks safe to it.
- A worker that takes an untyped `Job` can't be checked. The report lists those.
- To accept an issue, put `// inflight-ignore` and the reason above the line.
- The predictions are [tested against a real worker and Redis](test/worker.test.ts).
  [Design, trade-offs and limits](docs/design.md)

To work on it: `npm install`, then `npm test`. Set `REDIS_URL` to include the tests that need Redis.

It's the sister of [celery-inflight](https://github.com/karimfaisall/celery-inflight), which does this for Python.

MIT license.
