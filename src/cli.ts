#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { check } from './check.ts'
import { annotations, text } from './output.ts'

const USAGE = `Usage: bullmq-inflight check [base] [--type <file#Type>] [--strict] [--json]

  base       the branch, tag or commit that is deployed now (default: main)
  --type     compare this type instead of looking for workers: src/jobs.ts#JobData, or
             src/jobs.ts#Jobs.* for a map of job name to data. Use it if you wrap BullMQ in
             your own code. Can be repeated.
  --strict   fail on warnings too
  --json     print the report as JSON

Exit code: 0 no errors, 1 problems found, 2 the check couldn't run`

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      type: { type: 'string', multiple: true },
      strict: { type: 'boolean' },
      json: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  const [command, base = 'main'] = positionals
  if (values.help) {
    console.log(USAGE)
  } else if (command !== 'check' || positionals.length > 2) {
    throw new Error(USAGE)
  } else {
    const report = check(process.cwd(), base, values.type)
    console.log(values.json ? JSON.stringify(report, null, 2) : text(report))
    if (process.env.GITHUB_ACTIONS && !values.json) annotations(report).forEach((line) => console.log(line))
    if (report.issues.some((issue) => values.strict || issue.severity === 'error')) process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 2
}
