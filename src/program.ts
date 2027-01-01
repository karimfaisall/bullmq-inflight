import path from 'node:path'
import ts from 'typescript'
import type { Base } from './git.ts'

/** The old version of /repo/a.ts is loaded as /@base/repo/a.ts, next to the new one. */
const BASE = '/@base'

export const toBase = (file: string): string => BASE + file
export const isBase = (file: string): boolean => file.startsWith(`${BASE}/`)
export const realPath = (file: string): string => (isBase(file) ? file.slice(BASE.length) : file)

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true, // without strictNullChecks, "may be missing" can't be told apart from "always there"
  experimentalDecorators: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
}

/**
 * One TypeScript program that holds both versions of the code. Types from two programs can't be compared, and
 * with both versions in one, the compiler itself can answer "does an old job fit the new type?".
 */
export function loadBothVersions(root: string, base: Base, oldFiles: string[], newFiles: string[]): ts.Program {
  const disk = ts.createCompilerHost(OPTIONS, true)
  const inRepo = (file: string) => file.startsWith(`${root}/`) && !file.includes('/node_modules/')

  // Answers for real paths, as if the old version were checked out.
  const oldTree: ts.ModuleResolutionHost = {
    ...disk,
    fileExists(file) {
      const old = base.changed.get(file)
      return old ? old() !== null : disk.fileExists(file)
    },
    readFile(file) {
      const old = base.changed.get(file)
      return old ? (old() ?? undefined) : disk.readFile(file)
    },
    directoryExists: undefined, // so a folder deleted since then is still looked into
  }

  const host: ts.CompilerHost = {
    ...disk,
    fileExists: (file) => (isBase(file) ? oldTree.fileExists(realPath(file)) : disk.fileExists(file)),
    readFile: (file) => (isBase(file) ? oldTree.readFile(realPath(file)) : disk.readFile(file)),
    getSourceFile(file, language) {
      const text = host.readFile(file)
      return text === undefined ? undefined : ts.createSourceFile(file, text, language, true)
    },
    resolveModuleNameLiterals(names, from) {
      const file = realPath(from)
      const tree = isBase(from) ? oldTree : disk
      const options = inRepo(file) ? optionsFor(file) : OPTIONS
      return names.map(({ text }) => {
        const { resolvedModule } = ts.resolveModuleName(text, file, options, tree)
        if (!resolvedModule || !isBase(from) || !inRepo(resolvedModule.resolvedFileName)) return { resolvedModule }
        return { resolvedModule: { ...resolvedModule, resolvedFileName: toBase(resolvedModule.resolvedFileName) } }
      })
    },
  }
  return ts.createProgram([...oldFiles.map(toBase), ...newFiles], OPTIONS, host)
}

const optionsByConfig = new Map<string, ts.CompilerOptions>()

/** Adds the import aliases (`paths`) of the nearest tsconfig.json. In a monorepo, every package can have its own. */
function optionsFor(file: string): ts.CompilerOptions {
  const config = ts.findConfigFile(path.dirname(file), ts.sys.fileExists)
  if (!config) return OPTIONS
  let options = optionsByConfig.get(config)
  if (!options) {
    const host = { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {}, readDirectory: () => [] }
    const own = ts.getParsedCommandLineOfConfigFile(config, {}, host)?.options
    options = { ...OPTIONS, paths: own?.paths, baseUrl: own?.baseUrl, pathsBasePath: own?.pathsBasePath }
    optionsByConfig.set(config, options)
  }
  return options
}
