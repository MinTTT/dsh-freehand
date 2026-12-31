/** Native Freehand normally supplies the entire prompt. Allow the built-in
 * policy sections to participate while plan mode or goals are enabled. */
import { PERSONA_PREFIX_SECTION, PERSONA_SUFFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { liveToolSettings, SUBAGENT_TOOL_NAMES } from './tool-surface.js'

/**
 * Plan and goals are mounted by this preset and may contribute guidance.
 * Every other provider is represented by its selected tool schemas, not by
 * inherited global prompt sections. This default-deny boundary also covers
 * providers registered after an agent starts.
 */
const PLAN_SECTIONS = new Set(['plan:policy', 'plan:status'])
// Freehand itself mounts these capabilities. Keep their guidance so the
// model still sees instructions for the tools this preset deliberately enables:
// the platform shell, DSH's identity line, and delegation when switched on.
const NATIVE_SECTIONS = new Set([
  PERSONA_PREFIX_SECTION,
  PERSONA_SUFFIX_SECTION,
  'harness:identity',
  'tool:pwsh',
  'tool:bash',
])
const SUBAGENT_SECTIONS = new Set(SUBAGENT_TOOL_NAMES.map(name => `tool:${name}`))
const INHERITED_SECTION_RETIREMENT = 'An earlier inherited instruction no longer applies.'

export const name = 'freehand-persona'
export const inject = ['systemPrompt']

export function apply(ctx, { prefix }) {
  const settings = liveToolSettings(ctx)
  ctx.on('system-prompt/assemble', (assembly, _context, next) => {
    for (const section of assembly.sections) {
      const allowed = NATIVE_SECTIONS.has(section.name)
        || (settings?.enablePlan && PLAN_SECTIONS.has(section.name))
        || (settings?.enableGoal && section.name === 'tool:goal')
        || (settings?.enableSubagents && SUBAGENT_SECTIONS.has(section.name))
      // Do not carry provider-authored replacement or retirement prose
      // across the boundary. Blank unwanted active text; DSH emits the fixed
      // notice only when that text was admitted by an earlier composition.
      if (!allowed) {
        section.text = section.retire === true ? INHERITED_SECTION_RETIREMENT : ''
        section.replacement = INHERITED_SECTION_RETIREMENT
      }
    }
    return next()
  })
  ctx.systemPrompt.section({
    name: PERSONA_PREFIX_SECTION,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text: prefix,
    get complete() { return !settings?.enablePlan && !settings?.enableGoal },
  })
  ctx.systemPrompt.section({
    name: PERSONA_SUFFIX_SECTION,
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_SUFFIX'),
    text: '',
  })
  ctx.systemPrompt.suppressRuntimeContext()
}
