import { cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const libraryRoot = path.resolve(import.meta.dir, '..')

export const librarySource = (file: string) => JSON.stringify(path.join(libraryRoot, 'src', file))

export const viteModule = JSON.stringify(Bun.resolveSync('vite', libraryRoot))

export const expectedEcho = 'ping:packaged asset:text note'

// Put non-watched fixtures under node_modules/.cache so they resolve this repo's Vite and Nitro.
// Vite's watcher ignores node_modules, so watched fixtures live in the system temp directory.
export async function createFixtureDirectory(prefix: string, options: { watched?: boolean } = {}) {
  if (options.watched) return mkdtemp(path.join(tmpdir(), `bun-worker-${prefix}`))
  const cache = path.join(libraryRoot, 'node_modules/.cache')
  await mkdir(cache, { recursive: true })
  return mkdtemp(path.join(cache, prefix))
}

export async function writeFiles(directory: string, files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, file)), { recursive: true })
    await writeFile(path.join(directory, file), content)
  }
}

export async function createWorkerApp(prefix: string, options: { watched?: boolean; packageImport?: boolean } = {}) {
  const directory = await createFixtureDirectory(prefix, options)
  const libraryImport = options.packageImport ? JSON.stringify('bun-worker') : librarySource('index.ts')

  if (options.packageImport) {
    const installedPackage = path.join(directory, 'node_modules', 'bun-worker')
    await mkdir(installedPackage, { recursive: true })
    await cp(path.join(libraryRoot, 'package.json'), path.join(installedPackage, 'package.json'))
    await cp(path.join(libraryRoot, 'src'), path.join(installedPackage, 'src'), { recursive: true })
  }

  const files: Record<string, string> = {
    'node_modules/fixture-asset/package.json': '{ "name": "fixture-asset" }\n',
    'node_modules/fixture-asset/asset.txt': 'packaged asset',
    'note.txt': 'text note',
    'echo.worker.ts': `import assetBytes from 'fixture-asset/asset.txt' with { type: 'bytes' }
import note from './note.txt' with { type: 'text' }

export async function echo(job: string) {
  const asset = new TextDecoder().decode(assetBytes)
  return [job, asset, note].join(':')
}
`,
    'app.ts': `import { transfer, worker } from ${libraryImport}

// Non-ASCII text before the call — ✓ — checks that the build rewrite uses correct offsets.
const echoWorker = worker<typeof import('./echo.worker.ts')>(new URL('./echo.worker.ts', import.meta.url))
export const runEcho = (job: string) => echoWorker.echo(job)
export { transfer }
`,
  }
  if (options.packageImport) {
    files['package.json'] = '{ "type": "module", "dependencies": { "bun-worker": "*" } }\n'
  }
  await writeFiles(directory, files)
  return directory
}

export async function runScript(file: string, options: { cwd?: string; env?: Record<string, string> } = {}) {
  const child = Bun.spawn([process.execPath, file], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() }
}
