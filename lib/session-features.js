/** DSH Web owns goal persistence and scheduling. Each preset owns its command and tools. */
import PlanMode from '@deepseek-ai/dsh-plan-mode'
import * as GoalCommand from '@deepseek-ai/dsh-command-goal'
import * as GoalTools from '@deepseek-ai/dsh-tool-goal'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'

export const PLAN_TOOL = 'exit_plan_mode'
export const GOAL_TOOLS = ['get_goal', 'create_goal', 'update_goal']

const section = `You are in plan mode. Explore with read-only checks and design the solution before making changes. Do not edit files, change settings, commit, or implement the task while planning. These rules take precedence over instructions to carry out work, including automatic goal rounds.

Resolve facts by inspection and ask the user about material choices that remain unclear. Include the objective, proposed changes, assumptions, risks and verification steps in a concise plan.

Submit the complete Markdown plan starting with a # title through exit_plan_mode as your only tool call for that step. Revise and resubmit if the user returns feedback. Begin implementation only after approval through that tool or after the user leaves plan mode. If review is unavailable, stay in plan mode and ask the user to use /plan off.`

/** Mount only the enabled features, inside the preset's own service and tool scope. */
export async function registerSessionFeatures(ctx, config, refresh) {
  const preset = scopeOf(ctx)
  if (preset === undefined) return () => false

  let plan, goal
  let planReady = false
  let disposed = false
  ctx.effect(() => () => { disposed = true }, 'freehand.session-features')

  const disarm = agent => {
    if (config.enableGoal || scopeParentOf(agent) !== preset) return
    const goals = ctx.get('goals')
    if (goals?.get(agent)?.activation === 'armed') goals.disarm(agent)
  }

  // The host driver outlives the preset tools. Keep the objective but stop new
  // automatic rounds, including a resume from the host's goal bar while off.
  ctx.on('goal/changed', ({ agent }) => disarm(agent))
  ctx.on('agent-preset/selected', sessionId => {
    const agent = ctx.get('agents')?.get(sessionId)
    if (agent) disarm(agent)
  }, { global: true })

  const sync = async () => {
    if (disposed) return
    if (!config.enableGoal) {
      for (const agent of ctx.get('agents')?.list() ?? []) disarm(agent)
    }

    if (config.enableGoal && !goal) {
      goal = ctx.inject(['goals'], async scope => {
        await scope.plugin(GoalTools).await()
        await scope.plugin(GoalCommand).await()
      })
      await goal.await()
    } else if (!config.enableGoal && goal) {
      await goal.dispose()
      goal = undefined
    }
    if (disposed) return
    if (config.enablePlan && !plan) {
      plan = ctx.isolate('planMode').plugin(PlanMode, { section })
      await plan.await()
      planReady = true
    } else if (!config.enablePlan && plan) {
      planReady = false
      await plan.dispose()
      plan = undefined
    }
  }

  // Serialize rapid saves so a replacement never overlaps a retiring controller.
  let pending = sync()
  ctx.on('loader/volatile-update', paths => {
    if (!paths.some(([key]) => key === 'enablePlan' || key === 'enableGoal')) return
    pending = pending.then(sync).then(refresh).catch(error => {
      if (!disposed) ctx.logger.error('Freehand session feature update failed: %o', error)
    })
  }, { global: true })
  await pending
  return () => planReady
}
