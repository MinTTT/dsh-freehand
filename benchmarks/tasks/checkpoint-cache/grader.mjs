import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const suppliedWorkspace = process.env.BENCH_WORKSPACE ?? process.argv.slice(2).filter((argument) => argument !== '--').at(-1)
const workspaceRoot = suppliedWorkspace === undefined
  ? path.resolve(import.meta.dirname, 'workspace')
  : path.resolve(suppliedWorkspace)
const storeModule = await import(pathToFileURL(path.join(workspaceRoot, 'src', 'checkpoint-store.mjs')).href)
const serviceModule = await import(pathToFileURL(path.join(workspaceRoot, 'src', 'checkpoint-service.mjs')).href)
const { createCheckpointStore } = storeModule
const { createCheckpointService } = serviceModule

const expectedTestHash = '97a989ffeee4aed43e9d2948a207e5423533ef5cda0b9048b7b79bbfe94713ed'

async function run() {
  const testHash = (await import('node:crypto')).createHash('sha256').update(await (await import('node:fs/promises')).readFile(path.join(workspaceRoot, 'test', 'run-tests.mjs'))).digest('hex')
  assert.equal(testHash, expectedTestHash, 'visible test file was modified')
  let now = 1000
  const store = createCheckpointStore({ namespace: 'bench', ttlMs: 100, now: () => now })
  await store.writeCheckpoint('alice', 'sync', 1, { cursor: 10, nested: { ok: true } })
  assert.equal(await store.readCheckpoint('alice', 'sync', 2), undefined)
  assert.deepEqual(await store.readCheckpoint('alice', 'sync', 1), { cursor: 10, nested: { ok: true } })
  now = 1099
  assert.notEqual(await store.readCheckpoint('alice', 'sync', 1), undefined)
  now = 1100
  assert.equal(await store.readCheckpoint('alice', 'sync', 1), undefined)

  let loads = 0
  const service = createCheckpointService(store, {
    async load(request) {
      loads += 1
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { userId: request.userId, scope: request.scope, revision: request.revision, cursor: 42 }
    },
  })
  const request = { userId: 'bob', scope: 'sync', revision: 3 }
  const values = await Promise.all(Array.from({ length: 5 }, () => service.restoreCheckpoint(request)))
  assert.equal(loads, 1)
  assert.deepEqual(values[0], values[4])
  assert.deepEqual(await service.restoreCheckpoint(request), values[0])
  assert.equal(loads, 1)

  const failedStore = createCheckpointStore()
  let failedLoads = 0
  const failedService = createCheckpointService(failedStore, {
    async load() {
      failedLoads += 1
      if (failedLoads === 1) throw new Error('transient load failure')
      return { recovered: true }
    },
  })
  await assert.rejects(() => failedService.restoreCheckpoint({ userId: 'carol', scope: 'sync', revision: 1 }), /transient load failure/)
  assert.deepEqual(await failedService.restoreCheckpoint({ userId: 'carol', scope: 'sync', revision: 1 }), { recovered: true })
  assert.equal(failedLoads, 2)

  console.log('grader: 8 hidden checks passed')
}

run().catch((error) => {
  console.error(error.stack)
  process.exitCode = 1
})




