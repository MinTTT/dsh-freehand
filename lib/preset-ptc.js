/** Register the experimental Freehand PTC preset when the host supports PTC. */

export const name = 'freehand-ptc-preset'
export const inject = ['agentPresets']

const persona = {
  id: 'persona',
  name: '@deepseek-ai/dsh-persona',
  config: {
    prefix: `You are a Freehand agent powered by the {{model}} model.

Use the execution and memory tools exposed by this preset to work in the workspace.

- Solve the task directly through the exposed tools. Verify changes before replying.
- Use the available context capability to inspect, replace, or reread working history when it helps.
- Keep exact paths, errors, commands, and identifiers in memory notes when compressing context.
- Check the result of your changes before completing the task.`,
    // A complete persona suppresses the registry's generated tools:sdk section.
    complete: false,
    includeRuntimeContext: false,
  },
}

const ptcPreset = {
  id: 'freehand-ptc',
  name: 'Freehand PTC',
  description: 'Experimental Freehand preset with batched DSH tool programs.',
  order: 11,
  plugins: [
    persona,
    {
      id: 'tool-bash',
      name: '@deepseek-ai/dsh-tool-bash',
      disabled: process.platform === 'win32',
      config: { enableRunInBackground: false, promoteOnTimeout: false },
    },
    {
      id: 'tool-pwsh',
      name: '@deepseek-ai/dsh-tool-pwsh',
      disabled: process.platform !== 'win32',
      config: { enableRunInBackground: false, promoteOnTimeout: false },
    },
    {
      id: 'freehand-context',
      name: 'cordis:group',
      group: true,
      isolate: { compaction: true },
      config: [
        {
          id: 'freehand-compaction',
          name: '@minttttt/dsh-freehand/compaction',
          config: {
            auto: true,
            thresholdRatio: 0.9,
            headroomTokens: 16_384,
            retainTokens: 20_000,
          },
        },
        { id: 'command-compact', name: '@deepseek-ai/dsh-command-compact' },
        {
          id: 'freehand-ptc',
          name: '@minttttt/dsh-freehand/ptc',
          config: {
            presetId: 'freehand-ptc',
            restrictGlobalTools: true,
            statusLine: true,
            maxSubCallsPerMinute: 1024,
            maxParallelSubCalls: 10,
          },
        },
      ],
    },
  ],
}

/** Register the preset only when the host has the optional PTC registry package. */
export async function registerFreehandPtcPreset(ctx) {
  if (ctx.get('ptcRuntime') === undefined) return false
  try {
    await import('@deepseek-ai/dsh-tool-registry-ptc')
  } catch {
    return false
  }
  const dispose = await ctx.agentPresets.register(ptcPreset)
  ctx.effect(() => dispose, 'freehand.ptc-preset')
  return true
}

export async function apply(ctx) {
  await registerFreehandPtcPreset(ctx)
}