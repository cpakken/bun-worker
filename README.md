# bun-worker

Call a module's exported functions in a Bun worker, the same way on Vite's dev server, in Vite builds and preview, Nitro's Bun preset, compiled executables (JIT and AOT), `bun test`, and plain scripts. Requires Bun 1.5+.

## Usage

Write the worker as a plain module. Its exported functions are what callers can use.

```ts
// pdf.worker.ts
export async function renderReport(report: Report): Promise<Uint8Array> { … }
```

Create the worker from server code and call its functions. Each call runs in the worker and returns a promise.

```ts
// report.server.ts
import { worker } from 'bun-worker'

const pdf = worker<typeof import('./pdf.worker.ts')>(new URL('./pdf.worker.ts', import.meta.url))
const bytes = await pdf.renderReport(report)
```

Write the `new URL('./…', import.meta.url)` argument literally: builds find worker modules by that pattern and fail with an error for anything else.

Add the plugin so builds bundle the workers and the dev server restarts them after source changes:

```ts
// vite.config.ts
import { bunWorkerPlugin } from 'bun-worker/vite'
plugins: [bunWorkerPlugin() /* , tanstackStart(), ... */]
```

`bun test` and scripts need nothing extra: the worker starts from source, as on the dev server.

Arguments and results are copied between threads, so they must be structured-cloneable (no functions or class instances). Returned bytes (`ArrayBuffer`, typed arrays) move to the caller without a copy. To move a large argument instead of copying it, mark it; the caller's copy becomes unusable:

```ts
import { transfer } from 'bun-worker'
await parser.parse(transfer(bytes, [bytes.buffer]))
```

## Worker code is Bun code

The calling code goes through Vite; the worker module and everything it imports run as plain Bun in every environment, including the dev server. Use Bun's native equivalents of Vite features:

| Need | Vite | In a worker |
| --- | --- | --- |
| Path aliases | `resolve.alias` | tsconfig `paths` |
| Environment variables | `import.meta.env` | `process.env` or `Bun.env` |
| File contents as a string | `?raw` | `import text from './file.svg' with { type: 'text' }` |
| Binary asset (fonts, WASM) | `?url` | `import bytes from 'pkg/file.wasm' with { type: 'bytes' }` |

Other plugins' transforms and `import.meta.glob` aren't available. TypeScript types an import by its path, not its `with` attribute, so non-code imports need module declarations such as `declare module '*.wasm' { const bytes: Uint8Array; export default bytes }`.

`readFileAsset(path, import.meta.url)` is still exported for existing `with { type: 'file' }` callers, but is deprecated in favor of `with { type: 'bytes' }`.

## Deployment

- **Vite preview:** works out of the box; the plugin emits a sibling worker copy beside any calling chunk outside the worker's directory.
- **Nitro (Bun preset):** the plugin's Nitro hook packages the workers into `_ssr/`. Nothing to configure.
- **Compiled JIT (`bun-single-compile`):** point `application.workers` at the manifest so workers are staged as entrypoints:

  ```ts
  application: { kind: 'fetch', entry: 'dist/server/server.js', workers: 'dist/server/bun-workers.json' }
  ```

- **Compiled AOT (`bun compile` / `bun-single-compile --aot`):** works directly from the emitted literal `new Worker(new URL('./<worker-file>', import.meta.url))` and sibling file, with no manifest or worker staging required.
