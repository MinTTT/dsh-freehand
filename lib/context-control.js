/**
 * Freehand context-control Cordis plugin for DeepSeek Harness.
 *
 * Mounted inside the `freehand` agent preset's isolated compaction group:
 * 1. Registers the `context` tool (`list`, `replace`, `read`).
 * 2. Optionally restricts global tools on agents bound to this preset so the
 *    model sees only the Freehand surface (shell + `context` plus configured tools).
 * 3. Optionally appends Freehand's one-line context meter to shell tool outputs.
 *
 * @module @minttttt/dsh-freehand
 */

import z from '@deepseek-ai/schemastery'
import { createContextTool } from './context-tool.js'
import { registerStatusLineMeter } from './meter.js'
import { liveToolSettings, normalizeToolSurfaceConfig, restrictToolSurface } from './tool-surface.js'

export const name = 'freehand-context-control'

export const inject = ['tools', 'tokenMeter', 'sessionQuery', 'agents', 'compaction']

export const Config = z.object({
  presetId: z.string().default('freehand'),
  restrictGlobalTools: z.boolean().default(true),
  allowedTools: z.array(z.string()),
  additionalTools: z.array(z.string()).default([]).volatile(),
  enableSubagents: z.boolean().default(false).volatile(),
  enablePlan: z.boolean().default(false).volatile(),
  enableGoal: z.boolean().default(false).volatile(),
  statusLine: z.boolean().default(true),
})

export function apply(ctx, rawConfig = {}) {
  const config = normalizeToolSurfaceConfig(rawConfig, liveToolSettings(ctx))

  // 1. Register the model-facing `context` tool in this preset/agent scope.
  ctx.tools.register(createContextTool(ctx))

  // 2. Attach Freehand's concise status meter to shell tool outputs.
  if (config.statusLine) {
    registerStatusLineMeter(ctx)
  }

  // 3. Enforce Freehand's minimal tool surface on every agent bound to this preset,
  //    covering both direct creation/resume and blank-session preset switching.
  return restrictToolSurface(ctx, config)
}

export { registerFreehandPreset } from './preset-settings.js'
export { FreehandCompactionEngine, frameContextNote, collectProtectedSurfaceReasons } from './compaction.js'
export { createContextTool } from './context-tool.js'
export { snapshotContextMeter, formatStatusLine, appendStatusLine } from './meter.js'
