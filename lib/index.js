/**
 * Root Freehand settings and preset registration for the DSH bundle.
 *
 * Mounted once by `cordis.patch.yml` under `id: freehand-settings` with the
 * package root name. Exposes the volatile settings form, registers the Freehand
 * agent preset, and serves the grouped tool catalog to the browser settings page.
 */

import z from '@deepseek-ai/schemastery'
import { normalizeToolSurfaceConfig } from './tool-surface.js'
import { registerFreehandPreset } from './preset-settings.js'
import { FreehandToolCatalogService } from './tool-catalog.js'

export const name = 'freehand-settings'

export const inject = ['agentPresets']

export const Config = z.object({
  id: z.string().required(),
  name: z.string(),
  description: z.string(),
  order: z.number(),
  plugins: z.array(z.any()).required(),
  additionalTools: z.array(z.string()).default([]).volatile(),
  enableSubagents: z.boolean().default(false).volatile(),
})

export function apply(ctx, rawConfig = {}) {
  ctx.plugin(FreehandToolCatalogService)
  const config = normalizeToolSurfaceConfig(rawConfig)
  const live = {
    get additionalTools() { return config.additionalTools },
    get enableSubagents() { return config.enableSubagents },
  }
  ctx.provide('freehandToolSettings', live)
  const dispose = registerFreehandPreset(ctx, rawConfig)
  ctx.effect(() => dispose, 'freehand.preset')
}

export { registerFreehandPreset } from './preset-settings.js'
export { FreehandToolCatalogService } from './tool-catalog.js'
export { FreehandCompactionEngine, frameContextNote, collectProtectedSurfaceReasons } from './compaction.js'
export { createContextTool } from './context-tool.js'
export { snapshotContextMeter, formatStatusLine, appendStatusLine } from './meter.js'
