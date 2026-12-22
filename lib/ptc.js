/**
 * Optional Freehand PTC mode. It keeps one model-facing `run_code` entry and
 * exposes the selected DSH tools as TypeScript bindings inside that program.
 *
 * @module @minttttt/dsh-freehand/ptc
 */

import z from '@deepseek-ai/schemastery'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { createContextTool } from './context-tool.js'
import { registerStatusLineMeter } from './meter.js'
import { liveToolSettings, normalizeToolSurfaceConfig, restrictToolSurface } from './tool-surface.js'

export const name = 'freehand-ptc'

export const inject = [
  'tools',
  'tokenMeter',
  'sessionQuery',
  'agents',
  'compaction',
  'ptcRuntime',
  'systemPrompt',
]

export const Config = z.object({
  presetId: z.string().default('freehand'),
  restrictGlobalTools: z.boolean().default(true),
  allowedTools: z.array(z.string()),
  additionalTools: z.array(z.string()).default([]).volatile(),
  enableSubagents: z.boolean().default(false).volatile(),
  statusLine: z.boolean().default(true),
  maxSubCallsPerMinute: z.natural().min(1).default(1024),
  maxParallelSubCalls: z.natural().min(1).default(10),
})

export function apply(ctx, rawConfig = {}) {
  const config = normalizeToolSurfaceConfig(rawConfig, liveToolSettings(ctx))

  // Register context in this same scope so the PTC root binds it with the shell.
  ctx.tools.register(createContextTool(ctx))
  if (config.statusLine) {
    registerStatusLineMeter(ctx)
  }

  // Capture the native registrations before this plugin selects the PTC root.
  // The selected root later exposes only run_code through ctx.tools.getAll().
  const availableToolNames = ctx.tools.getAll(scopeOf(ctx)).map((tool) => tool.name)
  // Agent restrictions also filter the tools available through the PTC SDK.
  restrictToolSurface(ctx, config, availableToolNames)

  const registry = new PtcToolRegistry(ctx, {
    name: 'run_code',
    host: 'bound',
    description: 'Run a TypeScript program against the selected Freehand tools. '
      + 'Call tools with await tools.name(args), and use inspect(...) to show only useful results.',
    config: {
      maxSubCallsPerMinute: rawConfig.maxSubCallsPerMinute ?? 1024,
      maxParallelSubCalls: rawConfig.maxParallelSubCalls ?? 10,
    },
  })
  registry.mountRoot()
}