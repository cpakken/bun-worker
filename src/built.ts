import { workerModule } from './client'

export function builtWorker(name: string, start: () => Worker) {
  return workerModule(name, name, start)
}
