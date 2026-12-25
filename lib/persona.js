/** Native Freehand normally supplies the entire prompt. Allow the built-in
 * policy sections to participate while plan mode or goals are enabled. */
import { PERSONA_PREFIX_SECTION, PERSONA_SUFFIX_SECTION } from '@deepseek-ai/dsh-system-prompt'
import { liveToolSettings } from './tool-surface.js'

export const name = 'freehand-persona'
export const inject = ['systemPrompt']

export function apply(ctx, { prefix }) {
  const settings = liveToolSettings(ctx)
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
