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

  const releaseRestriction = (agent) => {
    const dispose = restrictionDisposers.get(agent)
    if (!dispose) return
    restrictionDisposers.delete(agent)
    try {
      dispose()
    } catch {
      // Agent context may already be disposed.
    }
  }

  const syncRestriction = (agent) => {
    const matches = agentBelongsToScope(ctx, agent, presetScope, config.presetId)
    if (!matches || !config.restrictGlobalTools) {
      releaseRestriction(agent)
      return
    }
    if (restrictionDisposers.has(agent)) return

    const requestedAllow = [...new Set([
      ...baseAllow,
      ...Array.isArray(config.additionalTools) ? config.additionalTools : [],
      ...(config.enableSubagents ? SUBAGENT_TOOL_NAMES : []),
    ])]

    // Filter against tools actually present in the inherited layers so
    // tools.restrict({ allow }) never throws on a missing optional tool.
    // A trailing * is a prefix rule. It lets the settings card expose
    // dynamic MCP tools whose names are not known when the preset starts.
    const parentScope = scopeParentOf(agent)
    const inheritedNames = availableToolNames === undefined
      ? new Set((ctx.tools.getAll ? ctx.tools.getAll(parentScope) : ctx.tools.definitions(parentScope))
        .map((definition) => definition.name))
      : new Set(availableToolNames)
    const allow = [...new Set(requestedAllow.flatMap((rule) => {
      if (typeof rule !== 'string') return []
      if (rule.endsWith('*')) {
        const prefix = rule.slice(0, -1)
        return [...inheritedNames].filter((name) => name.startsWith(prefix))
      }
      return [rule]
    }))].filter((toolName) => toolName === 'context' || inheritedNames.has(toolName))

    const dispose = agent.ctx.effect(() => {
      const lift = agent.ctx.tools.restrict({ allow })
      return () => {
        lift()
        if (restrictionDisposers.get(agent) === dispose) {
          restrictionDisposers.delete(agent)
        }
      }
    }, 'freehand.restrict-global-tools')
    restrictionDisposers.set(agent, dispose)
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

  const resyncRestrictions = () => {
    for (const agent of [...restrictionDisposers.keys()]) {
      releaseRestriction(agent)
      syncRestriction(agent)
    }
    for (const agent of ctx.agents.list()) {
      if (!restrictionDisposers.has(agent)) syncRestriction(agent)
    }
  }

  ctx.on('agent/disposed', ({ agent }) => {
    releaseRestriction(agent)
  })
  ctx.on('loader/volatile-update', resyncRestrictions)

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