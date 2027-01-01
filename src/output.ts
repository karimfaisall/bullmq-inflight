import type { Report } from './check.ts'

export function text({ issues, checked, unchecked, base }: Report): string {
  const blocks = issues.map((i) =>
    [
      `${i.file}:${i.line}  ${i.severity.toUpperCase()}  ${i.rule}  ${i.job}`,
      `  ${i.message}`,
      `  Fix: ${i.fix}`,
      '',
    ].join('\n'),
  )
  const errors = issues.filter((i) => i.severity === 'error').length
  const result = `${count(errors, 'error')}, ${count(issues.length - errors, 'warning')}`
  blocks.push(`Compared ${count(checked.length, 'job type')} with ${base.slice(0, 8)}: ${result}.`)
  if (unchecked.length > 0) blocks.push(`Not checked, because their data has no type: ${unchecked.join(', ')}.`)
  if (checked.length + unchecked.length === 0) {
    blocks.push('No workers found. Install your packages first, or point to your job types with --type.')
  }
  return blocks.join('\n')
}

/** Workflow commands that GitHub shows on the changed lines of a pull request. */
export function annotations({ issues }: Report): string[] {
  // Messages and properties have different rules: a comma would end a property.
  const message = (text: string) => text.replace(/[%\r\n]/g, encodeURIComponent)
  const property = (text: string) => text.replace(/[%\r\n:,]/g, encodeURIComponent)
  return issues.map((i) => {
    const where = `file=${property(i.file)},line=${i.line},title=${property(`${i.rule} ${i.job}`)}`
    return `::${i.severity} ${where}::${message(`${i.message} Fix: ${i.fix}`)}`
  })
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`
