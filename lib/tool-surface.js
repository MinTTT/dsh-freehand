/** Shared tool-surface configuration and restriction logic for Freehand presets. */

import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'

export const SUBAGENT_TOOL_NAMES = [
  'subagent',
  'subagent_fork',
  'list_subagent_models',
  'list_agents',
  'send_message',
  'interrupt_agent',
  'wait_agent',
]

/** Default direct tool allowlist for a Freehand session on the current OS. */
export function defaultAllowedTools() {
  return process.platform === 'win32' ? ['pwsh', 'context'] : ['bash', 'context']
}

/** Normalize the common configuration used by the native and PTC Freehand modes. */
function readConfigValue(value, fallback) {
  const current = value && typeof value.get === 'function' ? value.get() : value
  return current ?? fallback
}

export function normalizeToolSurfaceConfig(rawConfig = {}, liveSettings) {
  const read = (key, fallback) => readConfigValue(liveSettings?.[key] ?? rawConfig[key], fallback)
  return {
    presetId: read('presetId', 'freehand'),
    restrictGlobalTools: read('restrictGlobalTools', true),
    allowedTools: read('allowedTools'),
    get additionalTools() { return read('additionalTools', []) },
    get enableSubagents() { return read('enableSubagents', false) },
    get statusLine() { return read('statusLine', true) },
  }
}

export function liveToolSettings(ctx) {
  return ctx.get('freehandToolSettings')
}

/** Check whether an Agent currently belongs to this plugin scope or preset. */
function agentBelongsToScope(ctx, agent, presetScope, presetId) {
  if (presetScope !== undefined) {
    return scopeParentOf(agent) === presetScope
  }
  const presets = ctx.get('agentPresets')
  if (presets && typeof presets.composedPreset === 'function') {
    return presets.composedPreset(agent.ctx) === presetId
  }
  return true
}

/** Restrict inherited tools while leaving the Freehand plugin's own tools visible. */
export function restrictToolSurface(ctx, config, availableToolNames) {
  const presetScope = scopeOf(ctx)
  const baseAllow = Array.isArray(config.allowedTools) && config.allowedTools.length > 0
    ? config.allowedTools
    : defaultAllowedTools()
  const restrictionDisposers = new Map()
  let syncing = false
  let resyncPending = false

  const releaseRestriction = (agent) => {
    const record = restrictionDisposers.get(agent)
    if (!record) return
    restrictionDisposers.delete(agent)
    try {
      record.dispose()
    } catch {
      // Agent context may already be disposed.
    }
  }

  const availableNamesFor = (parentScope) => {
    if (availableToolNames !== undefined) return new Set(availableToolNames)
    const all = ctx.tools.getAll ? ctx.tools.getAll() : ctx.tools.definitions()
    const inherited = ctx.tools.getAll
      ? ctx.tools.getAll(parentScope)
      : ctx.tools.definitions(parentScope)
    return new Set([...all, ...inherited].map(definition => definition.name))
  }

  const syncRestriction = (agent) => {
    const matches = agentBelongsToScope(ctx, agent, presetScope, config.presetId)
    if (!matches || !config.restrictGlobalTools) {
      releaseRestriction(agent)
      return
    }

    const requestedAllow = [...new Set([
      ...baseAllow,
      ...Array.isArray(config.additionalTools) ? config.additionalTools : [],
      ...(config.enableSubagents ? SUBAGENT_TOOL_NAMES : []),
    ])]
    const parentScope = scopeParentOf(agent)
    const inheritedNames = availableNamesFor(parentScope)
    const allow = [...new Set(requestedAllow.flatMap((rule) => {
      if (typeof rule !== 'string') return []
      if (rule.endsWith('*')) {
        const prefix = rule.slice(0, -1)
        return [...inheritedNames].filter(name => name.startsWith(prefix))
      }
      return [rule]
    }))].filter(toolName => toolName === 'context' || inheritedNames.has(toolName))

    const previous = restrictionDisposers.get(agent)
    if (previous?.allow.length === allow.length && previous.allow.every((name, index) => name === allow[index])) return
    if (previous) releaseRestriction(agent)

    let dispose
    try {
      dispose = agent.ctx.effect(() => {
        const lift = agent.ctx.tools.restrict({ allow })
        return () => {
          lift()
          if (restrictionDisposers.get(agent)?.dispose === dispose) {
            restrictionDisposers.delete(agent)
          }
        }
      }, 'freehand.restrict-global-tools')
    } catch (error) {
      if (error?.code === 'INACTIVE_EFFECT') {
        releaseRestriction(agent)
        return
      }
      throw error
    }
    restrictionDisposers.set(agent, { dispose, allow })
  }

  const resyncRestrictions = () => {
    const live = new Set(ctx.agents.list())
    for (const agent of live) syncRestriction(agent)
    for (const agent of [...restrictionDisposers.keys()]) {
      if (!live.has(agent)) releaseRestriction(agent)
    }
  }

  const scheduleResync = () => {
    if (syncing) {
      resyncPending = true
      return
    }
    queueMicrotask(() => {
      if (syncing) {
        resyncPending = true
        return
      }
      syncing = true
      try {
        try { resyncRestrictions() } catch (error) { if (error?.code !== 'INACTIVE_EFFECT') throw error }
      } finally {
        syncing = false
        if (resyncPending) {
          resyncPending = false
          scheduleResync()
        }
      }
    })
  }

  // Track agents created or resumed directly in this preset scope.
  ctx.on('agent/created', ({ agent }) => {
    syncRestriction(agent)
  })

  // Track blank sessions switched into or away from this preset in Web UI.
  ctx.on('agent-preset/selected', (sessionId) => {
    const agent = ctx.agents.get(sessionId)
    if (agent) syncRestriction(agent)
  }, { global: true })

  ctx.on('agent/disposed', ({ agent }) => {
    releaseRestriction(agent)
  })
  ctx.on('loader/volatile-update', scheduleResync)
  // Optional tool providers, especially delegation providers, may register
  // after an Agent is created. Recompute only when the resulting allowlist
  // changes, so this listener cannot recurse on our own restriction updates.
  ctx.on('tools/change', scheduleResync)

  // Sync any already-live agents belonging to this scope and clean up on unload.
  for (const agent of ctx.agents.list()) {
    syncRestriction(agent)
  }

  ctx.effect(() => () => {
    for (const agent of [...restrictionDisposers.keys()]) {
      releaseRestriction(agent)
    }
  }, 'freehand.restrictions-cleanup')
}
