/** Host services used by the scripted suite and demo across DSH versions. */
import * as Session from '@deepseek-ai/dsh-session'
import ToolsService from '@deepseek-ai/dsh-tools'

// DSH 0.3 moved session storage and persistence orchestration out of dsh-session.
export const sessionPlugins = 'default' in Session
  ? [[Session.default]]
  : [
      [(await import('@deepseek-ai/dsh-session-store')).default],
      [(await import('@deepseek-ai/dsh-session-data-persisted')).default],
    ]

// The base profile supplies the native tool provider on all supported release lines.
export const nativeTools = typeof ToolsService.prototype.setRoot === 'function'
  ? await import('@deepseek-ai/dsh-tool-registry-native')
  : await import('@deepseek-ai/dsh-tool-executor-native')

/** Fork an already flushed session, including its complete event log. */
export async function forkAgent(ctx, session, sessionId, agentOptions) {
  if (typeof ctx.agents.createFromData === 'function') {
    const view = session.readonlyView()
    const data = await view.fork(sessionId, { at: Session.SessionSeq(view.seq - 1) })
    // DSH 0.3 requires mode, and 0.4 accepts 'create' for compatibility.
    return ctx.agents.createFromData(data, { mode: 'create', agentOptions })
  }
  const { events } = await ctx.sessionQuery.readSession(session.id)
  return ctx.agents.create({
    sessionId,
    seed: Session.buildForkSeed(events, Session.SessionSeq(events.length - 1)),
    inheritedEventCount: Session.SessionLogOffset(events.length),
    meta: { parentSession: session.id, isSeeded: true },
    agentOptions,
  })
}
