# Design

## Purpose

agri, canola, and dp-maintenance each carried copies of the Bun worker plugin and runtime, and the copies drifted. This library holds the one maintained copy. It covers only running and reaching Bun workers; app-specific rendering (Takumi setup, fonts, templates) stays in the apps, and unrelated shared code belongs in its own library.

## Model

- A worker is a plain module whose exported functions callers use through a typed proxy: `worker<typeof import('./pdf.worker.ts')>(new URL('./pdf.worker.ts', import.meta.url))`. Apps never write message handling, protocol types, or dispatch code.
- Worker code is pure Bun in every environment, including the dev server (tsconfig paths, `process.env`, `with { type: 'text' }`, `with { type: 'bytes' }`). Running workers in-process on dev previously forced apps into `BUN_WORKER_BUILD` branches and dev-only asset paths where copies drifted.
- Source mode (dev server, `bun test`, scripts) needs no module loader or Vite plugin transform: `worker()` generates a tiny entry (`serve(() => import(module))`) in the temp directory and starts a real `Worker`. Loader-based forms (`?bun-worker`, `bun-worker:`) broke under `bun test --parallel`, and Vite 8 drops import attributes from plugin hooks, ruling out `with { type: 'bun-worker' }`.
- Server builds rewrite each literal `worker(new URL('<path>', import.meta.url))` call to `builtWorker(name, () => new Worker(new URL('./<worker-file>', import.meta.url), { name }))` imported from `bun-worker/built`. Anything non-literal fails the build with an error.
- Using `bun-worker/built` (a `package.json` subpath export, with a `resolveId` fallback to `src/built.ts` for checkouts without `node_modules/bun-worker`) keeps emitted code free of filesystem paths and Windows backslashes, and avoids importing `worker.ts` at all in built bundles.
- `worker.ts` computes its temp-directory path lazily and `entry.ts` resolves `./host.ts` lazily so importing `bun-worker` (for example for `transfer`) has no top-level side effects and never pulls `host.ts` into built or AOT executables.

## Behavior

- One worker per module, started on first call, handling one call at a time, and holding the process open only while calls are pending.
- `host.ts` attaches `onmessage` before the module finishes loading so calls made during init (such as WASM setup) wait instead of being lost. A load failure rejects every call with that error.
- Errors keep their `name`, `message`, and worker stack. A crashed or exited worker rejects pending calls, and the next call starts a fresh one.
- Returned `ArrayBuffer`s and whole-buffer typed arrays transfer without copying; views into a larger buffer (such as WASM memory) are copied first so transferring does not detach worker-owned memory. Arguments copy unless marked with `transfer()`.
- The client registry and transfer marks live on `globalThis`: Vite's dev server can load this library as more than one module instance, and each must share the same state. Source workers key by module path; built workers key by name so bundles contain no local paths.
- On the dev server, any file change outside `node_modules` marks workers to restart once pending calls finish, because worker code sits outside Vite's module graph.
- Generated worker entries hash the module path into their filename so builds sharing a cache or temp directory never overwrite each other.
- Every built worker is always addressed as a sibling of the chunk that starts it (`./<worker-file>`), with zero runtime `existsSync` probing (probing is unreliable in compiled executables, where `existsSync` can return false for embedded workers that still load). When a calling chunk sits outside the worker's output directory (such as a root server entry), `generateBundle` emits a sibling copy beside it.

## Consumption

- Keep `vite` as a peer dependency only, never a devDependency. Bun installs a `file:` package's devDependencies into each consuming app, and a second copy of Vite triggers TypeScript comparison errors across mismatched versions. Bun installs non-optional peers automatically, so this repo still gets Vite for its own tests.
- `nitro` stays both an optional peer (canola has no Nitro) and a devDependency.
- `bunWorkerPlugin()` returns only `{ name: 'bun-worker' }`, so apps check it against their own Vite without comparing this library's Vite or Nitro types. Internally, the plugin uses `Omit<Plugin, 'nitro'> & { nitro: NitroModule }` because apps type-check this library's `.ts` source and the app's Nitro augments Vite's `Plugin` with its own `nitro` field, which otherwise clashes when Nitro pins differ.

## Environments

| Environment | Worker build & resolution | Binary assets (WASM, fonts) |
| --- | --- | --- |
| Vite dev, `bun test`, scripts | Source mode (`worker()` writes temp entry) | `with { type: 'bytes' }` (`Uint8Array`) |
| `vite build` / `vite preview` | `Bun.build` (`packages: 'external'`) + sibling copy beside calling chunk; `bun-workers.json` emitted | `with { type: 'bytes' }` |
| Nitro (Bun preset) | Nitro `compiled` hook rebundles `bun-workers.json` workers with `packages: 'bundle'` into `_ssr/`, beside relocated chunks | `with { type: 'bytes' }` |
| Compiled JIT (`bun-single-compile`) | Manifest workers staged beside the flattened root entrypoints; requires `application.workers` | `with { type: 'bytes' }` |
| Compiled AOT (`bun compile` / `--aot`) | Compiler follows the single static `new Worker(new URL('./<worker-file>', import.meta.url))` literal and sibling file directly; no manifest or staging needed | `with { type: 'bytes' }` |

- A worker build must produce a single file; a local `with { type: 'file' }` import would emit an unplaceable extra asset and fails the build instead of being silently dropped.
- Bun 1.5 implements `with { type: 'bytes' }` in runtime and `Bun.build` (inlining bytes directly as `Uint8Array`), removing per-environment path differences and Windows drive-letter `new URL()` bugs (`B:/~BUN/root/...`). `readFileAsset` remains exported and marked `@deprecated` until consuming apps finish migrating from `with { type: 'file' }`.

## Considered alternatives

- **Vite's own workers (`?worker`, `new Worker(new URL(...))`):** browser-targeted; dev serves them over HTTP (unloadable by Bun workers), SSR builds emit browser stubs and `/assets/...` URLs.
- **Vite Environment API server worker runner:** works in Vite 8, but Rolldown drops import attributes from externals, requires pre-building workers ahead of TanStack Start and Nitro, and relies on experimental APIs. Revisit only if workers need Vite plugin transforms.

## Tests

- Integration tests (`src/vite-plugin.test.ts`, `src/nitro.test.ts`, `src/plain-bun.test.ts`) build a small fixture app whose worker imports a packaged `bytes` asset and a local `text` asset, exercising Vite production/development builds, JIT and AOT standalone executables, Nitro outside the repository, Vite dev server restarts, plain scripts, parallel `bun test`, and non-literal URL rejection.
- Non-watched fixtures live under `node_modules/.cache` so they resolve this repo's Vite and Nitro; Vite's watcher ignores `node_modules`, so the dev-server reload test uses `tmpdir()` and imports Vite by absolute path.
- Runtime tests (`src/runtime.test.ts`) exercise real workers (concurrency, error fidelity, transfer/copy semantics, crash/restart, load errors) plus `readFileAsset`. They check rejections through `.then` rather than `expect(promise).rejects`, which can stall on worker-settled promises.
