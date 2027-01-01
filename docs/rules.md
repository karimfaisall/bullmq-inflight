# Rules

| Rule                 | What happens                                                             | Level   |
| -------------------- | ------------------------------------------------------------------------ | ------- |
| `new-required-field` | Waiting jobs don't have the field, so the worker reads `undefined`       | error   |
| `became-required`    | Waiting jobs that left the field out break                               | error   |
| `field-renamed`      | Waiting jobs only have the old name, so the worker reads `undefined`     | error   |
| `type-changed`       | Waiting jobs still have the old type                                     | error   |
| `value-removed`      | Waiting jobs may still have a value the worker no longer knows           | error   |
| `type-narrowed`      | `string` became `'sms' \| 'mail'`: fine if it only ever had these values | warning |
| `job-removed`        | The worker is gone or has a new name, so nothing runs its waiting jobs   | warning |
| `rolling-deploy`     | Workers still on the old code can't read new jobs during the deploy      | warning |

Use `--strict` to fail on warnings too. To accept one finding, add a comment above the line it points at:
`// inflight: ignore[field-renamed]`.

Exit codes: `0` no errors, `1` problems found, `2` the check couldn't run.

## Which workers it finds

- **NestJS**: `@Processor` classes, including queue names from constants and enums.
- **Plain BullMQ**: `new Worker<Data>(...)` and any function that takes a `Job<Data>`.
- **Zod** and any other library that gives you a TypeScript type.

A worker that takes an untyped `Job` can't be checked. The report lists those.

## If you wrap BullMQ in your own code

Point it at the type that describes your jobs. `--type` can be repeated, and the action takes `types`, one per line.

```bash
npx bullmq-inflight check main --type 'src/queues.ts#JobData'   # one type or a union
npx bullmq-inflight check main --type 'src/queues.ts#Jobs.*'    # a map of job name to data
```
