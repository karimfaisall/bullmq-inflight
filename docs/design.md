# Design

## The problem

BullMQ stores a job as JSON in Redis. Nothing records which version of the code wrote it. TypeScript checks the code that
adds a job against the code that runs it, but only within one version. A deploy puts two versions on either side of the
queue, and nothing checks that pair.

| Written by | Read by     | When                                                      | Level   |
| ---------- | ----------- | --------------------------------------------------------- | ------- |
| old code   | new workers | jobs that are waiting, delayed or retrying at deploy time | error   |
| new code   | old workers | while a rolling deploy is halfway                         | warning |

The first happens whatever order you deploy in, so it fails the build. Deploying workers first avoids the second.

In JavaScript this is often silent. A Celery task that misses an argument crashes. A worker that reads a missing field gets
`undefined` and carries on, and BullMQ marks the job as completed.

## Decisions

**Let the compiler compare the types.** Real payloads are Zod schemas, unions, generics and mapped types. Writing my own
comparison for all of those would be a second, worse type checker. Instead, both versions are loaded into one TypeScript
program, the old files under a made-up folder, `/@base`. Then "does an old job fit the new worker?" is one call:
`checker.isTypeAssignableTo(oldData, newData)`.

**Explain, and correct, only what doesn't fit.** The compiler says yes or no. [`compare.ts`](../src/compare.ts) walks the two
types to find out which field is the reason. It also allows what the compiler refuses but JSON doesn't care about:
`undefined` is the same as missing, a `Date` is a string, and an enum is just its value.

**Find workers by type, not by pattern.** Any function that takes a `Job<Data>` reads `Data` from a queue. That one rule
covers NestJS processors, plain functions and classes. Decorators only add the queue name. Most large projects wrap BullMQ
in their own code, so no rule finds everything. `--type` lets you name the type yourself, which beats guessing.

**Never run the code.** Importing a NestJS app needs a database, Redis and secrets. Reading types needs only the
installed packages.

**Read only what changed from git.** A file that is the same in both versions is read from disk both times. There is no
second checkout, so nothing has to be cleaned up.

**Say what wasn't checked.** A worker that takes `Job` or `Job<any>` can't be checked. The report lists it, so that "no
errors" isn't mistaken for "safe".

**TypeScript 6, not 7.** The new native compiler is faster, but its programming interface is young. This tool needs to
place two versions of a file side by side and resolve imports differently for each. It comes with its own copy of
TypeScript 6, so your project can use any version.

## Structure

```text
git.ts       the old version: what changed, and its content
program.ts   both versions in one TypeScript program
payloads.ts  finds the data type of every worker
compare.ts   old type and new type in, list of mismatches out
rules.ts     turns a mismatch into a rule, a level and a fix
check.ts     runs the steps
output.ts    text and GitHub annotations
cli.ts       arguments and exit codes
```

There are no plugins, no config file and one dependency.

## What it can't catch

- **Meaning.** `amount` in euros becoming `amount` in cents has the same type.
- **Code that ignores the types.** If the type is wrong or cast to `any`, so is the answer.
- **An optional field that is renamed to another optional field.** Both versions say the field may be missing.
- **Types from packages that aren't installed or built.** They count as `any`. In a monorepo, build your packages first.
- **Rules that aren't types**, such as `.min()` or `.refine()` in Zod.
- **Job names handled in a `switch`.** It compares the data of a queue, not the code inside the worker.
- **What is really in your queue.** It knows what jobs could look like. Delayed and repeating jobs can be much older than
  the last deploy, so leave old fields in for as long as your longest delay.
