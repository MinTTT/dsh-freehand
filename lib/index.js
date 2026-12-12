/**
 * Freehand context-control Cordis plugin for DeepSeek Harness.
 *
 * Mounted inside the `freehand` agent preset's isolated compaction group:
 * 1. Registers the `context` tool (`list`, `replace`, `read`).
 * 2. Optionally restricts global tools on agents bound to this preset so the
 *    model sees only the Freehand surface (shell + `context`).
 * 3. Optionally appends Freehand's one-line context meter to shell tool outputs.
 *
 * @module @minttttt/dsh-freehand
 */

import z from '@deepseek-ai/schemastery'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import { createContextTool } from './context-tool.js'
import { registerStatusLineMeter } from './meter.js'

export const name = 'freehand-context-control'

export const inject = ['tools', 'tokenMeter', 'sessionQuery', 'agents', 'compaction']

export const Config = z.object({
  presetId: z.string().default('freehand'),
  restrictGlobalTools: z.boolean().default(true),
  allowedTools: z.array(z.string()),
  statusLine: z.boolean().default(true),
})

/** Default tool allowlist for a Freehand session on the current OS. */
function defaultAllowedTools() {
  return process.platform === 'win32' ? ['pwsh', 'context'] : ['bash', 'context']
}

/** Check whether an agent currently belongs to this plugin's preset scope. */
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

export function apply(ctx, rawConfig = {}) {
  const config = {
    presetId: rawConfig.presetId ?? 'freehand',
    restrictGlobalTools: rawConfig.restrictGlobalTools ?? true,
    allowedTools: rawConfig.allowedTools,
    statusLine: rawConfig.statusLine ?? true,
  }

  const presetScope = scopeOf(ctx)
  const requestedAllow = Array.isArray(config.allowedTools) && config.allowedTools.length > 0
    ? config.allowedTools
    : defaultAllowedTools()

  // 1. Register the model-facing `context` tool in this preset/agent scope.
  ctx.tools.register(createContextTool(ctx))

  // 2. Attach Freehand's concise status meter to shell tool outputs.
  if (config.statusLine) {
    registerStatusLineMeter(ctx)
  }

  // 3. Enforce Freehand's minimal tool surface on every agent bound to this preset,
  //    covering both direct creation/resume and blank-session preset switching.
  if (config.restrictGlobalTools) {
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
      if (!matches) {
        releaseRestriction(agent)
        return
      }
      if (restrictionDisposers.has(agent)) return

      // Filter against tools actually present in the inherited layers (global + preset)
      // so `tools.restrict({ allow })` never throws on a missing platform tool.
      const parentScope = scopeParentOf(agent)
      // DSH 0.3 exposes the native registry through getAll().
      const inherited = ctx.tools.getAll ? ctx.tools.getAll(parentScope) : ctx.tools.definitions(parentScope)
      const inheritedNames = new Set(inherited.map((definition) => definition.name))
      const allow = requestedAllow.filter((toolName) => inheritedNames.has(toolName))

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

    ctx.on('agent/disposed', ({ agent }) => {
      releaseRestriction(agent)
    })

    // Sync any already-live agents belonging to this scope and ensure cleanup on unload.
    for (const agent of ctx.agents.list()) {
      syncRestriction(agent)
    }

    ctx.effect(() => () => {
      for (const agent of [...restrictionDisposers.keys()]) {
        releaseRestriction(agent)
      }
    }, 'freehand.restrictions-cleanup')
  }
}

export { FreehandCompactionEngine, frameContextNote, collectProtectedSurfaceReasons } from './compaction.js'
export { createContextTool } from './context-tool.js'
export { snapshotContextMeter, formatStatusLine, appendStatusLine } from './meter.js'
