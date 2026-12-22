import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import * as Include from '@deepseek-ai/cordis-plugin-include'

export function parsePatch(raw) {
  if (typeof Include.parseEntryYaml === 'function') return Include.parseEntryYaml(raw)
  // cordis-plugin-include 1.1 carries js-yaml and the entry schema, but no parser helper.
  const yaml = createRequire(import.meta.resolve('@deepseek-ai/cordis-plugin-include'))('js-yaml')
  return yaml.load(raw, { schema: Include.entryListSchema })
}

export function registerFreehandPreset(ctx, config) {
  const raw = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  const definition = parsePatch(raw).flatMap(row => row.insert ?? []).find(row => row.id === 'freehand-settings')?.config
  if (definition === undefined) throw new Error('Freehand settings patch row is missing')
  const agentPresets = ctx.get('agentPresets')
  if (agentPresets === undefined) throw new Error('agentPresets service is required to register Freehand')
  return agentPresets.register(definition)
}
