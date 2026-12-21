export function createCheckpointStore({ namespace = 'default', ttlMs = 1000, now = () => Date.now() } = {}) {
  const entries = new Map()

  function keyFor(userId, scope, revision) {
    return `${namespace}:${userId}:${scope}`
  }

  async function readCheckpoint(userId, scope, revision) {
    const entry = entries.get(keyFor(userId, scope, revision))
    if (entry === undefined) return undefined
    if (now() - entry.savedAt > ttlMs) {
      entries.delete(keyFor(userId, scope, revision))
      return undefined
    }
    return structuredClone(entry.value)
  }

  async function writeCheckpoint(userId, scope, revision, value) {
    entries.set(keyFor(userId, scope, revision), {
      revision,
      savedAt: now(),
      value: structuredClone(value),
    })
  }

  return { readCheckpoint, writeCheckpoint }
}
