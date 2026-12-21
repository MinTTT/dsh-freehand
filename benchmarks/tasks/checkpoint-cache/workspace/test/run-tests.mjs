import assert from 'node:assert/strict'
import { createCheckpointStore } from '../src/checkpoint-store.mjs'
import { createCheckpointService } from '../src/checkpoint-service.mjs'

const failures = []

async function check(name, fn) {
  try {
    await fn()
    console.log(`PASS ${name}`)
  } catch (error) {
    failures.push({ name, error })
  }
}

await check('revision isolation', async () => {
  const store = createCheckpointStore()
  await store.writeCheckpoint('alice', 'sync', 1, { cursor: 10 })
  assert.equal(await store.readCheckpoint('alice', 'sync', 2), undefined)
})

await check('expiry boundary', async () => {
  let now = 1000
  const store = createCheckpointStore({ ttlMs: 100, now: () => now })
  await store.writeCheckpoint('alice', 'sync', 1, { cursor: 10 })
  now = 1100
  assert.equal(await store.readCheckpoint('alice', 'sync', 1), undefined)
})

await check('concurrent restore deduplicates loading', async () => {
  const store = createCheckpointStore()
  let loads = 0
  const service = createCheckpointService(store, {
    async load() {
      loads += 1
      await new Promise((resolve) => setTimeout(resolve, 10))
      return { cursor: 42 }
    },
  })
  const request = { userId: 'alice', scope: 'sync', revision: 1 }
  const values = await Promise.all([
    service.restoreCheckpoint(request),
    service.restoreCheckpoint(request),
    service.restoreCheckpoint(request),
  ])
  assert.equal(loads, 1)
  assert.deepEqual(values, [{ cursor: 42 }, { cursor: 42 }, { cursor: 42 }])
})

if (failures.length > 0) {
  for (const failure of failures) {
    for (let i = 1; i <= 18; i += 1) {
      console.log(`FAIL suite_${String(i).padStart(2, '0')} > ${failure.name}`)
      console.log(`  FixtureBootstrapError: repeated replay failure ${i}`)
      console.log(`    at benchmark/test/run-tests.mjs:${i + 20}:5`)
    }
    console.log(`UNIQUE_ROOT_MARKER: ${failure.name}`)
    console.log(failure.error.stack)
  }
  console.log(`Summary: ${failures.length} checks failed`)
  process.exitCode = 1
} else {
  console.log('Summary: 3 checks passed, 0 failed')
}
