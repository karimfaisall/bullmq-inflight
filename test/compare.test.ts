import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { checkChange } from './project.ts'

/** Changes the type of a job's data and returns what would break, as `rule message`. */
function change(t: TestContext, before: string, after: string): string[] {
  const file = (type: string) => `${type.includes('type Data') ? type : `export type Data = ${type}`}`
  const report = checkChange(t, { 'jobs.ts': file(before) }, { 'jobs.ts': file(after) }, ['jobs.ts#Data'])
  return report.issues.map((i) => `${i.severity} ${i.rule} ${/`([^`]+)`/.exec(i.message)?.[1] ?? ''}`)
}

const cases: [name: string, before: string, after: string, expected: string[]][] = [
  ['nothing changed', '{ a: string }', '{ a: string }', []],
  ['new optional field', '{ a: string }', '{ a: string; b?: number }', []],
  ['new required field', '{ a: string }', '{ a: string; b: number }', ['error new-required-field b']],
  ['required field that may be undefined', '{ a: string }', '{ a: string; b: number | undefined }', []],
  ['renamed field', '{ amount: number }', '{ total: number }', ['error field-renamed total']],
  [
    'one field replaced by two',
    '{ id: string }',
    '{ ownerId: string; groupId: string }',
    ['error new-required-field ownerId', 'error new-required-field groupId', 'warning rolling-deploy id'],
  ],
  ['removed field', '{ a: string; b: number }', '{ a: string }', ['warning rolling-deploy b']],
  ['became required', '{ a?: string }', '{ a: string }', ['error became-required a']],
  ['became optional', '{ a: string }', '{ a?: string }', ['warning rolling-deploy a']],
  ['changed type', '{ id: number }', '{ id: string }', ['error type-changed id']],
  ['one of several types', '{ id: Date }', '{ id: number | { at: string } }', ['error type-changed id']],
  ['no longer null', '{ id: string | null }', '{ id: string }', ['error type-changed id']],
  ['wider type', '{ id: number }', '{ id: number | string }', ['warning rolling-deploy id']],
  ['nested in an array', '{ to: { a: 1 }[] }', '{ to: { a: 1; b: string }[] }', ['error new-required-field to[].b']],
  ['removed value', "{ via: 'sms' | 'mail' }", "{ via: 'mail' }", ['error value-removed via']],
  ['new value', "{ via: 'mail' }", "{ via: 'sms' | 'mail' }", ['warning rolling-deploy via']],
  ['literals became a number', "{ size: 's' | 'm' }", '{ size: number }', ['error type-changed size']],
  ['string became literals', '{ via: string }', "{ via: 'sms' | 'mail' }", ['warning type-narrowed via']],
  ['Date to string is the same JSON', '{ at: Date }', '{ at: string }', []],
  ['Date to number', '{ at: Date }', '{ at: number }', ['error type-changed at']],
  ['any is not checked', '{ a: any }', '{ a: { b: string } }', []],
  ['unknown to a type', '{ a: unknown }', '{ a: { b: string } }', []],
  ['record of another type', 'Record<string, string>', 'Record<string, number>', ['error type-changed *']],
  [
    'kind of job removed',
    "{ type: 'a'; x: string } | { type: 'b'; y: string }",
    "{ type: 'a'; x: string }",
    ['warning job-removed '],
  ],
  [
    'only the kind of job that changed',
    "{ type: 'a'; x: string } | { type: 'b'; y: string }",
    "{ type: 'a'; x: string } | { type: 'b'; y: string; z: string }",
    ['error new-required-field z'],
  ],
  [
    'one type split into kinds, where only one kind got a new field',
    "{ type: 'begin' | 'resume'; id: string }",
    "{ type: 'begin'; id: string } | { type: 'resume'; id: string; reason: string }",
    ['error new-required-field reason'],
  ],
  [
    'kinds within kinds',
    "{ job: 'flow'; type: 'begin' | 'resume' } | { job: 'mail' }",
    "{ job: 'flow'; type: 'begin' } | { job: 'flow'; type: 'resume'; reason: string } | { job: 'mail' }",
    ['error new-required-field reason'],
  ],
  [
    'an enum is its value, whatever else is in it',
    "enum E { A = 'a', B = 'b' }; export type Data = { type: E.A }",
    "enum E { A = 'a', C = 'c' }; export type Data = { type: E.A }",
    [],
  ],
  [
    'recursive type',
    'export type Data = { id: string; children: Data[] }',
    'export type Data = { id: string; children: Data[]; name: string }',
    ['error new-required-field name'],
  ],
]

for (const [name, before, after, expected] of cases) {
  test(name, (t) => assert.deepEqual(change(t, before, after), expected))
}
