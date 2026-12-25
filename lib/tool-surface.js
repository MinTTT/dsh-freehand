/** Shared tool-surface configuration and restriction logic for Freehand presets. */

import { GOAL_TOOLS, PLAN_TOOL, registerSessionFeatures } from './session-features.js'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import * as SubagentTool from '@deepseek-ai/dsh-tool-subagent'
import * as SubagentControl from '@deepseek-ai/dsh-tool-subagent-control'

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
    get enablePlan() { return read('enablePlan', false) },
    get enableGoal() { return read('enableGoal', false) },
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
export async function restrictToolSurface(ctx, config, ptcRegistry) {
  const presetScope = scopeOf(ctx)
  const baseAllow = Array.isArray(config.allowedTools) && config.allowedTools.length > 0
    ? config.allowedTools
    : defaultAllowedTools()
  const restrictionDisposers = new Map()
  let queued = false
  let disposed = false
  let delegation

  const definitions = scope => ptcRegistry
    ? ptcRegistry.bindings(scope)
    : ctx.tools.getAll ? ctx.tools.getAll(scope) : ctx.tools.definitions(scope)

  // Web keeps the backends on the host and mounts these tools per preset.
  // Respect deployments that already supply their own delegation tools.
  const syncDelegation = () => {
    if (presetScope === undefined) return
    const enabled = config.enableSubagents && !definitions().some(tool => SUBAGENT_TOOL_NAMES.includes(tool.name))
    if (!enabled) {
      delegation?.dispose()
      delegation = undefined
    } else if (!delegation) {
      delegation = ctx.inject(['subagents'], scope => {
        scope.plugin(SubagentControl, { interrupt: false })
        scope.plugin(SubagentTool, { provider: 'spawn', toolName: 'subagent', modelSelection: true, modelDiscovery: true })
        scope.plugin(SubagentTool, { provider: 'fork', toolName: 'subagent_fork' })
      })
    }
  }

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
    // Host registries may offer a tool only to individual agents. Include their
    // unscoped names as well as the preset's own shell, context and delegation.
    const names = new Set([...definitions(), ...definitions(parentScope)].map(tool => tool.name))
    // DSH 0.3 adds the exit tool per agent on first entry. Its name is valid
    // for restrictions as soon as the scoped controller includes its registry.
    if (planReady()) names.add(PLAN_TOOL)
    if (!config.enablePlan) names.delete(PLAN_TOOL)
    if (!config.enableGoal) for (const name of GOAL_TOOLS) names.delete(name)
    return names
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
      ...(config.enablePlan ? [PLAN_TOOL] : []),
      ...(config.enableGoal ? GOAL_TOOLS : []),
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
    }))].filter(toolName => toolName !== 'run_code' && inheritedNames.has(toolName))

    const previous = restrictionDisposers.get(agent)
    if (previous?.allow.length === allow.length && previous.allow.every((name, index) => name === allow[index])) return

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
    // Keep the old mask in force until its replacement has been installed.
    if (previous) releaseRestriction(agent)
    restrictionDisposers.set(agent, { dispose, allow })
  }

  const resyncRestrictions = () => {
    syncDelegation()
    const live = new Set(ctx.agents.list())
    for (const agent of live) syncRestriction(agent)
    for (const agent of [...restrictionDisposers.keys()]) {
      if (!live.has(agent)) releaseRestriction(agent)
    }
  }

  const scheduleResync = () => {
    if (queued || disposed) return
    queued = true
    queueMicrotask(() => {
      queued = false
      if (disposed) return
      try {
        resyncRestrictions()
      } catch (error) {
        // A registry can be between unload and reload. The replacement emits tools/change.
        if (error?.code !== 'TOOL_REGISTRY_UNAVAILABLE' && error?.code !== 'INACTIVE_EFFECT') throw error
      }
    })
  }

  const planReady = await registerSessionFeatures(ctx, config, scheduleResync)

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
  // The settings row owns the volatile references, outside this preset's scope.
  ctx.on('loader/volatile-update', paths => {
    if (paths.some(([key]) => key === 'enableSubagents' || key === 'additionalTools')) scheduleResync()
  }, { global: true })
  // Optional tool providers, especially delegation providers, may register
  // after an Agent is created. Recompute only when the resulting allowlist
  // changes, so this listener cannot recurse on our own restriction updates.
  ctx.on('tools/change', scheduleResync)

  // Sync any already-live agents belonging to this scope and clean up on unload.
  resyncRestrictions()

  ctx.effect(() => () => {
    disposed = true
    for (const agent of [...restrictionDisposers.keys()]) {
      releaseRestriction(agent)
    }
  }, 'freehand.restrictions-cleanup')
}
