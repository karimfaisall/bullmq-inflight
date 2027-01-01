import ts from 'typescript'

/** One reason why data of one type isn't what code written for another type expects. */
export interface Mismatch {
  kind: 'missing' | 'optional' | 'value' | 'narrowed' | 'type'
  /** Where in the job data, such as `user.emails[]`. Empty for the data itself. */
  path: string
  /** What the data has. */
  from: string
  /** What the code expects. */
  to: string
  /** The field the code reads, or the type it belongs to. */
  symbol?: ts.Symbol
  /** Which kind of job, if the data is a union: `name: "send"`. */
  variant?: string
  /** For `missing`: a field that only the data has and that could be the same thing under its old name. */
  renamedFrom?: string
}

const UNKNOWN = ts.TypeFlags.Any | ts.TypeFlags.Unknown
const ABSENT = ts.TypeFlags.Undefined | ts.TypeFlags.Void

export const isUnknown = (type: ts.Type): boolean => (type.flags & UNKNOWN) !== 0

/**
 * Everything that goes wrong when `expected` code reads `data`. Empty means every possible job works.
 *
 * TypeScript decides whether types fit. What this adds is the reason, and the cases where a type check is stricter
 * than reading JSON back from Redis: `undefined` is the same as missing, a Date is a string, and an enum is its value.
 */
export function mismatches(checker: ts.TypeChecker, data: ts.Type, expected: ts.Type): Mismatch[] {
  const visiting: [ts.Type, ts.Type][] = []
  const kinds = variants(data)
  const all = kinds.length > 1 ? kinds.flatMap((kind) => compareKind(kind)) : compare(data, expected, '')
  return [...new Map(all.map((m) => [[m.kind, m.path, m.variant, m.kind === 'value' && m.from].join(' '), m])).values()]

  /** One kind of job in a union such as `{ name: 'send', data: Email } | { name: 'sync', data: Account }`. */
  function compareKind(kind: ts.Type): Mismatch[] {
    const tag = checker.getPropertiesOfType(kind).find((p) => literalValue(checker.getTypeOfSymbol(p)) !== undefined)
    const variant = tag && `${tag.name}: ${JSON.stringify(literalValue(checker.getTypeOfSymbol(tag)))}`
    return compare(kind, expected, '').map((m) => ({ ...m, variant }))
  }

  function compare(data: ts.Type, expected: ts.Type, path: string, symbol?: ts.Symbol): Mismatch[] {
    data = asJson(data)
    expected = asJson(expected)
    if (isUnknown(data) || checker.isTypeAssignableTo(data, expected)) return []

    if (visiting.some(([a, b]) => a === data && b === expected)) return [] // a recursive type
    visiting.push([data, expected])
    const result = variants(data)
      .filter((variant) => !(variant.flags & ABSENT)) // handled by the field that holds it
      .map((variant) => compareVariant(variant, expected, path, symbol))
    visiting.pop()

    // If no variant fits, the type changed. Listing every value of an enum that became a number helps nobody.
    const all = result.flat()
    const isNewType = all.length > 1 && all.every((m) => m.path === path && (m.kind === 'value' || m.kind === 'type'))
    return isNewType && result.every((r) => r.length > 0) ? [typeChange(data, expected, path, symbol)] : all
  }

  /** One way the data can look. It has to fit one of the expected variants, so report the closest one. */
  function compareVariant(data: ts.Type, expected: ts.Type, path: string, symbol?: ts.Symbol): Mismatch[] {
    if (checker.isTypeAssignableTo(data, expected)) return []
    const options = variants(expected).map(asJson)
    const value = literalValue(data)
    if (value !== undefined) {
      const accepted = options.map(literalValue).filter((v) => v !== undefined)
      if (accepted.includes(value)) return []
      if (accepted.length === 0) return [typeChange(data, expected, path, symbol)]
      return [valueGone(data, path, symbol)]
    }
    // `string` became `'sms' | 'mail'`. Often the values were always these, and only the type got better.
    const base = variants(expected).find((o) => literalValue(o) !== undefined)
    if (base && checker.isTypeAssignableTo(checker.getBaseTypeOfLiteralType(base), data)) {
      return [{ ...typeChange(data, expected, path, symbol), kind: 'narrowed' }]
    }
    if (!(data.flags & ts.TypeFlags.StructuredType)) return [typeChange(data, expected, path, symbol)]
    return compareKinds(data, options, path, symbol)
  }

  /** `{ type: 'sms' }` is never a broken `{ type: 'email' }`, so compare each kind of job only with its own kind. */
  function compareKinds(data: ts.Type, options: ts.Type[], path: string, symbol?: ts.Symbol): Mismatch[] {
    const tag = findTag(data, options)
    if (!tag) return closest(data, options, path, symbol)
    const tagPath = join(path, tag.name)
    return variants(checker.getTypeOfSymbol(tag)).flatMap((kind) => {
      const sameKind = options.filter((option) => literals(option, tag.name)?.includes(literalValue(kind)!))
      if (sameKind.length === 0) return [valueGone(kind, tagPath, symbol)]
      const compareRest = sameKind.length < options.length ? compareKinds : closest // kinds can have kinds of their own
      return compareRest(data, sameKind, path, symbol).filter((m) => m.path !== tagPath)
    })
  }

  /** The mismatches with the option that fits best. */
  function closest(data: ts.Type, options: ts.Type[], path: string, symbol?: ts.Symbol): Mismatch[] {
    const found = options.map((option) => compareShape(data, option, path)).filter((m) => m !== undefined)
    if (found.length === 0) return [typeChange(data, options[0]!, path, symbol)]
    return found.reduce((best, next) => (next.length < best.length ? next : best))
  }

  /** The field that says which kind of job this is, such as `type` in `{ type: 'sms' } | { type: 'email' }`. */
  function findTag(data: ts.Type, options: ts.Type[]): ts.Symbol | undefined {
    return checker.getPropertiesOfType(data).find(({ name }) => {
      const values = options.map((option) => literals(option, name))
      if (!literals(data, name) || !values.every((v) => v !== undefined)) return false
      return options.length === 1 || new Set(values.map(String)).size > 1
    })
  }

  /** The values a field can have, if it only accepts fixed ones. */
  function literals(type: ts.Type, field: string): (string | number | boolean)[] | undefined {
    const symbol = type.getProperty(field)
    const values = symbol && variants(checker.getTypeOfSymbol(symbol)).map(literalValue)
    return values?.every((v) => v !== undefined) ? values : undefined
  }

  /** Compares field by field, or returns `undefined` if the two aren't the same kind of thing. */
  function compareShape(data: ts.Type, expected: ts.Type, path: string): Mismatch[] | undefined {
    if (!(data.flags & ts.TypeFlags.StructuredType) || !(expected.flags & ts.TypeFlags.StructuredType)) return
    if (checker.isArrayLikeType(data) || checker.isArrayLikeType(expected)) {
      const [from, to] = [data, expected].map((t) => checker.getIndexTypeOfType(t, ts.IndexKind.Number))
      return from && to && !checker.isTupleType(expected) ? compare(from, to, `${path}[]`) : undefined
    }
    const found: Mismatch[] = []
    for (const field of checker.getPropertiesOfType(expected)) {
      const type = checker.getTypeOfSymbol(field)
      if (type.getCallSignatures().length > 0) continue // functions don't survive JSON
      const required = !isUnknown(type) && !mayBeAbsent(field, type)
      const old = data.getProperty(field.name)
      if (!old) {
        if (!required || checker.getIndexTypeOfType(data, ts.IndexKind.String)) continue
        const renamedFrom = findOldName(data, expected, type)
        found.push({
          kind: 'missing',
          path: join(path, field.name),
          from: '',
          to: show(type),
          symbol: field,
          renamedFrom,
        })
        continue
      }
      const oldType = checker.getTypeOfSymbol(old)
      if (required && mayBeAbsent(old, oldType)) {
        found.push({
          kind: 'optional',
          path: join(path, field.name),
          from: show(oldType),
          to: show(type),
          symbol: field,
        })
      }
      found.push(...compare(oldType, type, join(path, field.name), field))
    }
    const values = checker.getIndexTypeOfType(expected, ts.IndexKind.String)
    if (values) {
      for (const field of checker.getPropertiesOfType(data)) {
        if (!expected.getProperty(field.name))
          found.push(...compare(checker.getTypeOfSymbol(field), values, join(path, field.name)))
      }
      const oldValues = checker.getIndexTypeOfType(data, ts.IndexKind.String)
      if (oldValues) found.push(...compare(oldValues, values, join(path, '*')))
    }
    // One old field can't have become two new ones.
    const isOnlyOne = (m: Mismatch) => found.filter((other) => other.renamedFrom === m.renamedFrom).length === 1
    return found.map((m) => (m.renamedFrom && !isOnlyOne(m) ? { ...m, renamedFrom: undefined } : m))
  }

  /** The one field that disappeared and has the type of the one that's missing, if there is exactly one. */
  function findOldName(data: ts.Type, expected: ts.Type, type: ts.Type): string | undefined {
    const gone = checker
      .getPropertiesOfType(data)
      .filter((p) => !expected.getProperty(p.name) && compare(checker.getTypeOfSymbol(p), type, '').length === 0)
    return gone.length === 1 ? gone[0]!.name : undefined
  }

  /** What's left after JSON.stringify and JSON.parse: a Date, for example, is whatever its toJSON returns. */
  function asJson(type: ts.Type): ts.Type {
    const toJson = type.getProperty('toJSON')
    const signature = toJson && checker.getTypeOfSymbol(toJson).getCallSignatures()[0]
    return signature ? checker.getReturnTypeOfSignature(signature) : type
  }

  function mayBeAbsent(field: ts.Symbol, type: ts.Type): boolean {
    if (field.flags & ts.SymbolFlags.Optional) return true
    return variants(type).some((variant) => variant.flags & ABSENT)
  }

  function typeChange(data: ts.Type, expected: ts.Type, path: string, symbol?: ts.Symbol): Mismatch {
    return { kind: 'type', path, from: show(data), to: show(expected), symbol }
  }

  function valueGone(value: ts.Type, path: string, symbol?: ts.Symbol): Mismatch {
    return { kind: 'value', path, from: JSON.stringify(literalValue(value)), to: 'other values', symbol }
  }

  function literalValue(type: ts.Type): string | number | boolean | undefined {
    if (type.isStringLiteral() || type.isNumberLiteral()) return type.value
    if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type) === 'true'
    return undefined
  }

  function show(type: ts.Type): string {
    const text = checker.typeToString(type).replace(/ \| undefined$/, '')
    return text.length > 80 ? `${text.slice(0, 77)}...` : text
  }
}

const join = (path: string, name: string): string => (path ? `${path}.${name}` : name)
const variants = (type: ts.Type): ts.Type[] => (type.isUnion() ? type.types : [type])
