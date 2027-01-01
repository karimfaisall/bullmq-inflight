import ts from 'typescript'
import { isBase, realPath } from './program.ts'

/** The type of the data that one worker, or one entry of a job map, expects to find in a job. */
export interface Payload {
  /** Stays the same between versions, so the two can be paired up. */
  id: string
  label: string
  type: ts.Type
  /** The function, class or type that declares it. */
  node: ts.Node
  /** Runs jobs itself, unlike a helper function or a type. */
  isWorker?: boolean
  /** True if `id` is the name stored in Redis. If it disappears, waiting jobs have nobody to run them. */
  isStoredName?: boolean
}

/** A type given by hand: `src/jobs.ts#JobData`, or `src/jobs.ts#Jobs.*` for a map of job name to data. */
export interface TypeRef {
  file: string
  name: string
  isMap: boolean
}

/** Any file that can contain a worker. */
export const WORKER_FILE = `from ['"](bullmq|bull|@nestjs/bull|@nestjs/bullmq)['"]|@Process\\(`

export function findPayloads(program: ts.Program, files: string[], refs: TypeRef[]): Payload[] {
  const checker = program.getTypeChecker()
  const found = new Map<string, Payload>()
  const add = (payload: Payload) => {
    // Two workers with one name, such as two classes called EmailProcessor: tell them apart by file.
    const taken = found.has(payload.id)
    const id = taken ? `${payload.id} ${realPath(payload.node.getSourceFile().fileName)}` : payload.id
    found.set(id, { ...payload, id })
  }

  for (const file of files) {
    const source = program.getSourceFile(file)
    if (source) visit(source)
  }
  for (const ref of refs) fromTypeRef(ref)
  return [...found.values()]

  function visit(node: ts.Node): void {
    if (ts.isNewExpression(node)) {
      const type = checker.getTypeAtLocation(node)
      if (isFromBull(type, 'Worker')) {
        const queue = nameOf(node.arguments?.[0])
        const data = checker.getTypeArguments(type as ts.TypeReference)[0]
        if (data) {
          const label = `queue "${queue.text}"`
          add({ id: queue.text, label, type: data, node, isWorker: true, isStoredName: queue.isValue })
        }
        return // its processor reads the same data
      }
    }
    if (ts.isFunctionLike(node) && 'body' in node && node.body) fromFunction(node)
    ts.forEachChild(node, visit)
  }

  /** Every function that takes a `Job<Data>` reads `Data` from a queue. NestJS decorators add the real names. */
  function fromFunction(node: ts.SignatureDeclaration): void {
    const param = node.parameters[0]
    if (!param) return
    const process = decorator(node, /^Process$/)
    const processor = ts.isClassLike(node.parent) ? decorator(node.parent, /^Processor$/) : undefined
    if (decorator(node, /^On[A-Z]/)) return // an event listener: it sees the job, but doesn't run it

    const type = checker.getTypeAtLocation(param)
    const isJob = isFromBull(type, 'Job')
    if (!isJob && !process) return
    const dataProperty = isJob && type.getProperty('data')
    const data = dataProperty ? checker.getTypeOfSymbolAtLocation(dataProperty, param) : type

    const method = node.name?.getText()
    if (processor && (process || method === 'process')) {
      const names = [processor, process].flatMap((call) => call?.arguments.slice(0, 1).map(nameOf) ?? [])
      const label = names.length > 1 ? `job "${names[1]!.text}"` : `queue "${names[0]?.text}"`
      const id = names.map((name) => name.text).join(' / ')
      add({ id, label, type: data, node, isWorker: true, isStoredName: names.every((name) => name.isValue) })
    } else {
      const id = [ts.isClassLike(node.parent) && node.parent.name?.text, method].filter(Boolean).join('.')
      const label = id || 'job handler'
      add({ id: label, label, type: data, node })
    }
  }

  function fromTypeRef(ref: TypeRef): void {
    const source = program.getSourceFile(ref.file)
    const module = source && checker.getSymbolAtLocation(source)
    const symbol = module && checker.getExportsOfModule(module).find((s) => s.name === ref.name)
    if (!symbol) {
      if (isBase(ref.file)) return // it's new
      throw new Error(`${ref.file} doesn't export a type called ${ref.name}`)
    }
    const type = checker.getDeclaredTypeOfSymbol(symbol)
    const node = symbol.declarations?.[0] ?? source!
    if (!ref.isMap) return add({ id: ref.name, label: ref.name, type, node })
    for (const entry of checker.getPropertiesOfType(type)) {
      const id = `${ref.name}["${entry.name}"]`
      const data = checker.getTypeOfSymbol(entry)
      add({ id, label: `job "${entry.name}"`, type: data, node: entry.declarations?.[0] ?? node, isStoredName: true })
    }
  }

  /** The value of `'email'`, `QueueName.Email`, `{ name: 'email' }` or `SendEmailJob.name`, or else the code itself. */
  function nameOf(node: ts.Expression | undefined): { text: string; isValue: boolean } {
    if (!node) return { text: '(no name)', isValue: false }
    if (ts.isObjectLiteralExpression(node)) {
      const name = node.properties.find((p) => p.name?.getText() === 'name')
      if (name && ts.isPropertyAssignment(name)) return nameOf(name.initializer)
    }
    const type = checker.getTypeAtLocation(node)
    if (type.isStringLiteral()) return { text: type.value, isValue: true }
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'name') {
      const owner = checker.getTypeAtLocation(node.expression)
      if (owner.getConstructSignatures().length > 0) return { text: owner.symbol.name, isValue: true }
    }
    return { text: node.getText(), isValue: false }
  }
}

function decorator(node: ts.Node, name: RegExp): ts.CallExpression | undefined {
  if (!ts.canHaveDecorators(node)) return
  return ts
    .getDecorators(node)
    ?.map((d) => d.expression)
    .filter(ts.isCallExpression)
    .find((call) => name.test(call.expression.getText()))
}

function isFromBull(type: ts.Type, name: string): boolean {
  const file = type.symbol?.name === name && type.symbol.declarations?.[0]?.getSourceFile().fileName
  return !!file && /\/node_modules\/(@types\/)?bull(mq)?\//.test(file)
}
