#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { check, type Report } from './check.ts'

const USAGE = `Usage: bullmq-inflight check <ref> [--type <file#Type>] [--json]

  <ref>      the branch, tag or commit that is deployed now
  --type     compare this type instead of looking for workers: src/jobs.ts#JobData, or
             src/jobs.ts#Jobs.* for a map of job name to data. Use it if you wrap BullMQ in
             your own code. Can be repeated.
  --json     print the report as JSON

Exit code: 0 no errors, 1 waiting jobs would break, 2 the check couldn't run`

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { type: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean' } },
  })
  const [command, ref] = positionals
  if (values.help) {
    console.log(USAGE)
  } else if (command !== 'check' || !ref || positionals.length > 2) {
    throw new Error(USAGE)
  } else {
    const report = check(process.cwd(), ref, values.type)
    console.log(values.json ? JSON.stringify(report, null, 2) : render(report))
    if (process.env.GITHUB_ACTIONS && !values.json) annotate(report)
    if (report.issues.some((issue) => issue.severity === 'error')) process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 2
}

function render({ issues, checked, unchecked, base }: Report): string {
  const blocks = issues.map((i) =>
    [
      `${i.severity.toUpperCase()}  ${i.job}  ${i.rule}`,
      `  ${i.file}:${i.line}`,
      `  ${i.message}`,
      `  Fix: ${i.fix}`,
      '',
    ].join('\n'),
  )
  const errors = issues.filter((i) => i.severity === 'error').length
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`
  const result = `${count(errors, 'error')}, ${count(issues.length - errors, 'warning')}`
  blocks.push(`Compared ${count(checked.length, 'job type')} with ${base.slice(0, 8)}: ${result}.`)
  if (unchecked.length > 0) blocks.push(`Not checked, because their data has no type: ${unchecked.join(', ')}.`)
  if (checked.length + unchecked.length === 0) {
    blocks.push('No workers found. Install your packages first, or point to your job types with --type.')
  }
  return blocks.join('\n')
}

/** Shows each issue on its line in the pull request. */
function annotate({ issues }: Report): void {
  // Messages and properties have different rules: a comma would end a property.
  const message = (text: string) => text.replace(/[%\r\n]/g, encodeURIComponent)
  const property = (text: string) => text.replace(/[%\r\n:,]/g, encodeURIComponent)
  for (const i of issues) {
    const where = `file=${property(i.file)},line=${i.line},title=${property(`${i.job} ${i.rule}`)}`
    console.log(`::${i.severity} ${where}::${message(`${i.message} ${i.fix}`)}`)
  }
}
