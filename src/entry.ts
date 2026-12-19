import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function workerEntrySource(moduleFile: string) {
  // Resolve lazily so importing `bun-worker` never pulls `host.ts` into built or AOT executables.
  const hostFile = toImportSpecifier(fileURLToPath(new URL('./host.ts', import.meta.url)))
  return `import { serve } from ${JSON.stringify(hostFile)}
serve(() => import(${JSON.stringify(toImportSpecifier(moduleFile))}))
`
}

// Hash the module path so entries sharing a temp or cache directory never overwrite each other.
export function workerEntryFileName(name: string, moduleFile: string) {
  return `${name}-${Bun.hash(moduleFile).toString(36)}.worker.ts`
}

export function toWorkerName(moduleFile: string): string {
  const baseName = path
    .basename(moduleFile)
    .replace(/\.[^.]+$/, '')
    .replace(/\.worker$/, '')
  const name = baseName
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase()

  if (!name) throw new Error(`Could not derive a name for Bun worker: ${moduleFile}`)
  return name
}

function toImportSpecifier(file: string) {
  return path.sep === '\\' ? file.replaceAll('\\', '/') : file
}
