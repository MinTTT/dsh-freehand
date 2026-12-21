export function createCheckpointService(store, { load } = {}) {
  if (typeof load !== 'function') throw new TypeError('load must be a function')

  async function restoreCheckpoint(request) {
    const cached = await store.readCheckpoint(request.userId, request.scope, request.revision)
    if (cached !== undefined) return cached

    const value = await load(request)
    await store.writeCheckpoint(request.userId, request.scope, request.revision, value)
    return structuredClone(value)
  }

  return { restoreCheckpoint }
}
