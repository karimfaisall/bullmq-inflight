# bullmq-inflight

[![CI](https://github.com/karimfaisall/bullmq-inflight/actions/workflows/ci.yml/badge.svg)](https://github.com/karimfaisall/bullmq-inflight/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/bullmq-inflight)](https://www.npmjs.com/package/bullmq-inflight)

**Your types and tests pass, and the deploy still breaks the jobs already waiting in the queue.**

TypeScript only sees the new code. Redis still holds jobs written by the old code, and new workers pick them up right
after a deploy. Some crash. The worst ones run without an error, on the wrong data.

`bullmq-inflight` compares your branch with what is deployed and tells you before you merge.

![A refund of 5 EUR that was waiting in the queue refunds the whole order after the deploy, and bullmq-inflight catches it](docs/demo.gif)

## Try it

In any git repo that uses BullMQ and TypeScript, with its packages installed:

```bash
npx bullmq-inflight check main    # or whichever branch is deployed
```

It has one dependency, TypeScript, and never runs your code.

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
      - run: npm ci # your job types may come from packages
      - uses: karimfaisall/bullmq-inflight@v0.1.0
```

## Does this happen in real projects?

Yes. In **614 commits** that touched job data in 8 open-source projects, including Langfuse, Novu and Immich, it found
errors in **20 commits**. I read the code of all 20, and **13** had nothing in place for jobs that were already waiting.
[See every one](docs/scan.md), and why an error doesn't mean there was an outage.

One was in Novu, where a commit made a field required in a web socket job. 24 days later the maintainers merged
["fix(ws): contextKeys undefined"](https://github.com/novuhq/novu/commit/d5446dd493953cbd60db261e96b33fcbd78585dc), which
makes the worker accept jobs without it again.

## Good to know

- It finds fields that were added, removed, renamed or changed, and workers that were renamed or removed.
  [All 8 rules](docs/rules.md)
- It checks types, not meaning. Changing `amount` from euros to cents looks safe to it.
- It reads NestJS processors, plain BullMQ workers and Zod types. If you wrap BullMQ in your own code,
  [point it at your job types](docs/rules.md#if-you-wrap-bullmq-in-your-own-code).
- The predictions are tested against a real worker and Redis. [Design and trade-offs](docs/design.md)

To work on it: `npm install`, then `npm test`. Set `REDIS_URL` to include the tests that need Redis.

For Python there is [celery-inflight](https://github.com/karimfaisall/celery-inflight).

MIT license.
