import { readFileSync } from 'node:fs'
import * as Include from '@deepseek-ai/cordis-plugin-include'

export function registerFreehandPreset(ctx, config) {
  const raw = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const definition = Include.parseEntryYaml(raw).flatMap(row => row.insert ?? []).find(row => row.id === 'freehand-settings')?.config
  if (definition === undefined) throw new Error('Freehand settings patch row is missing')
  const agentPresets = ctx.get('agentPresets')
  if (agentPresets === undefined) throw new Error('agentPresets service is required to register Freehand')
  return agentPresets.register(definition)
}
