import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { WorkerModule } from './types'
import { workerModule } from './client'
import { toWorkerName, workerEntryFileName, workerEntrySource } from './entry'

/**
 * Calls a module's exported functions in a Bun worker. Pass the module as
 * `new URL('./module.ts', import.meta.url)`, written literally so builds can find it.
 */
export function worker<Module>(moduleUrl: URL): WorkerModule<Module> {
  // Source-only: builds rewrite `worker()` calls to `builtWorker()` with a literal worker URL.
  const moduleFile = fileURLToPath(moduleUrl)
  const name = toWorkerName(moduleFile)
  return workerModule(moduleFile, name, () => {
    // Compute lazily so `worker.ts` has no top-level side effects when tree-shaken in builds.
    const entryFile = path.join(tmpdir(), 'bun-worker', workerEntryFileName(name, moduleFile))
    writeIfChanged(entryFile, workerEntrySource(moduleFile))
    return new Worker(entryFile, { name })
  }) as WorkerModule<Module>
}

function writeIfChanged(file: string, source: string) {
  let current: string | undefined
  try {
    current = readFileSync(file, 'utf8')
  } catch {
    current = undefined
  }
  if (current === source) return
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, source)
}
