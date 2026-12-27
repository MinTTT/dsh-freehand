/**
 * Freehand compaction backend: combines an official-FreeHand-style automatic
 * pressure guard (90% threshold, 16,384-token reserve, 20,000-token recent
 * tail) with model-authored notes recorded by the `context` tool as durable
 * DSH surface replacements using the standard compaction event protocol.
 *
 * @module @minttttt/dsh-freehand/compaction
 */

import { randomUUID } from 'node:crypto'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import {
  CompactionId,
  ManualCompactionError,
  compactCheckpointSource,
  toolPairingBalancedAfter,
  toolPairingBalancedBefore,
} from '@deepseek-ai/dsh-compaction'
import { createUserMessage, errorChain } from '@deepseek-ai/dsh-llm'
import { SessionSeq } from '@deepseek-ai/dsh-session'

const NOTE_OPEN_TAG = '<context-note>'
const NOTE_CLOSE_TAG = '</context-note>'

/**
 * Format a concise Freehand checkpoint message carrying the model's note and
 * pointers to the shadowed event seq range so originals remain retrievable.
 */
export function frameContextNote(note, { startSeq, endSeq, itemCount, shadowedTokens }) {
  const rangeLabel = startSeq === endSeq ? `seq ${startSeq}` : `seqs ${startSeq}-${endSeq}`
  const itemLabel = itemCount === 1 ? '1 item' : `${itemCount} items`
  const header = `[Context note replacing ${rangeLabel} (${itemLabel}, ~${shadowedTokens.toLocaleString('en-US')} tokens). Retrieve originals with context(action="read", seq=...).]`
  return [
    {
      type: 'text',
      text: `${header}\n\n${NOTE_OPEN_TAG}\n${note}\n${NOTE_CLOSE_TAG}`,
    },
  ]
}

/**
 * Identify surface seqs that v1 model-controlled editing must preserve:
 * - system prompts (`system/message`)
 * - developer directives (`developer/message`)
 * - the current open turn's human user request (`user/message` with `source.kind === 'user'`)
 * - the currently executing open step (`seq >= lastStepStartSeq` while a step is open,
 *   or any trailing unbalanced tool-call tail)
 */
export function collectProtectedSurfaceReasons(surfaceEvents, turnBoundary) {
  const reasons = new Map()
  const openTurnStartSeq = turnBoundary?.openTurnStartSeq ?? null
  const openStepStartSeq = turnBoundary?.lastStepBoundary?.kind === 'start'
    ? turnBoundary.lastStepStartSeq
    : null

  const currentTurnHumanSeqs = new Set()
  if (openTurnStartSeq !== null) {
    for (const event of surfaceEvents) {
      if (event.seq < openTurnStartSeq) continue
      if (
        event.type === 'user/message'
        && event.surfaceOp === 'append'
        && event.data?.source?.kind === 'user'
      ) {
        currentTurnHumanSeqs.add(event.seq)
      }
    }
  }

  for (let i = 0; i < surfaceEvents.length; i += 1) {
    const event = surfaceEvents[i]
    if (event.type === 'system/message') {
      reasons.set(event.seq, i === 0 ? 'system-head' : 'system-message')
    } else if (event.type === 'developer/message') {
      reasons.set(event.seq, 'developer-directive')
    } else if (currentTurnHumanSeqs.has(event.seq)) {
      reasons.set(event.seq, 'current-user-request')
    } else if (openStepStartSeq !== null && event.seq >= openStepStartSeq) {
      reasons.set(event.seq, 'active-step')
    }
  }
  return reasons
}

/**
 * Inspect lightweight event records backwards to confirm no compaction lock is
 * currently active after the newest seed boundary.
 */
function assertNoActiveCompactionFromRecords(records) {
  let latestEndSeedSeq
  let unmatchedStartSeq
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i]
    if (latestEndSeedSeq === undefined && record.type === 'session/end-seed') {
      latestEndSeedSeq = record.seq
    }
    if (unmatchedStartSeq === undefined) {
      if (record.type === 'compaction/start') {
        unmatchedStartSeq = record.seq
      } else if (record.type === 'compaction/end') {
        unmatchedStartSeq = null
      }
    }
    if (latestEndSeedSeq !== undefined && unmatchedStartSeq !== undefined) break
  }
  if (
    typeof unmatchedStartSeq === 'number'
    && (latestEndSeedSeq === undefined || latestEndSeedSeq <= unmatchedStartSeq)
  ) {
    throw new ManualCompactionError(
      'busy',
      'context replace: another compaction is already in progress on this session',
    )
  }
}

/** Resolve the provider/model attribution for compaction/summary. */
function resolveRouteAttribution(session, agent) {
  const routed = session.requestHeader()?.config
  if (routed?.provider && routed?.model) {
    return { provider: routed.provider, model: routed.model }
  }
  if (agent?.options?.provider && agent?.options?.model) {
    return { provider: agent.options.provider, model: agent.options.model }
  }
  return { provider: 'freehand', model: 'model-authored' }
}

// DSH 0.4 reserves a quarter of the free space when fitting a summary.
// Its default minimum of 16,384 would exceed the 12,288 usable at our trigger.
function summaryMinimum(policy, defaults = {}) {
  const headroom = policy.headroomTokens ?? defaults.headroomTokens
  const cap = policy.maxTokens ?? defaults.maxTokens ?? headroom
  return Math.min(16_384, cap, Math.max(1, Math.floor(headroom * 0.75)))
}

/**
 * Preset-scoped compaction backend for Freehand sessions.
 *
 * Enables official-FreeHand-style automatic pressure compaction by default:
 * `auto: true`, `thresholdRatio: 0.9`, `headroomTokens: 16384`, and
 * `retainTokens: 20000` (unless a caller supplies an explicit retention policy).
 * Manual `/compact` support from `BasicCompactionEngine` remains available, and
 * `replaceRegionWithNote()` adds deliberate, model-authored surface replacement.
 */
export class FreehandCompactionEngine extends BasicCompactionEngine {
  constructor(ctx, config = {}) {
    const policy = {
      ...config,
      thresholdRatio: config.thresholdRatio ?? 0.9,
      headroomTokens: config.headroomTokens ?? 16_384,
      auto: config.auto ?? true,
    }
    if (config.retainTokens === undefined && config.retainRatio === undefined) {
      policy.retainTokens = 20_000
    }
    // Older hosts reject unknown keys. Newer hosts ignore retainTokens unless
    // retainTail is enabled and otherwise quote recent tool output in the summary.
    const fields = BasicCompactionEngine.Config.dict
    if (fields?.retainTail) policy.retainTail ??= true
    if (fields?.minSummaryTokens && config.minSummaryTokens === undefined) {
      policy.minSummaryTokens = summaryMinimum(policy)
      if (config.modelPolicies) {
        policy.modelPolicies = config.modelPolicies.map(model => ({
          ...model,
          minSummaryTokens: model.minSummaryTokens ?? summaryMinimum(model, policy),
        }))
      }
    }
    super(ctx, policy)
  }

  /**
   * Replace an inclusive positional span of completed surface nodes with a
   * model-authored note, writing the full DSH compaction transaction:
   * `compaction/start` -> `compaction/summary` -> `user/message` (replace) -> `compaction/end`.
   *
   * @param {object} params
   * @param {import('@deepseek-ai/dsh-session').Session} params.session
   * @param {import('@deepseek-ai/dsh-agent').Agent} params.agent
   * @param {number} params.startSeq
   * @param {number} params.endSeq
   * @param {string} params.note
   * @param {import('@deepseek-ai/dsh-session-query').SessionQueryEngine} params.sessionQuery
   * @param {import('@deepseek-ai/dsh-agent').TurnBoundaryProjection} params.turnBoundary
   */
  async replaceRegionWithNote({
    session,
    agent,
    startSeq: rawStart,
    endSeq: rawEnd,
    note,
    sessionQuery,
    turnBoundary,
  }) {
    const trimmedNote = typeof note === 'string' ? note.trim() : ''
    if (trimmedNote.length === 0) {
      throw new Error('context replace requires a non-empty note describing what to retain')
    }

    const startSeq = SessionSeq(rawStart)
    const endSeq = SessionSeq(rawEnd)

    // Read-only inspection through sessionQuery (no deprecated synchronous session readers).
    const [surfaceSnap, records] = await Promise.all([
      sessionQuery.readSurface(session.id),
      sessionQuery.listEvents(session.id),
    ])

    // Re-check live surface synchronously right before committing so no async gap can stale it.
    const liveNodes = session.surface.nodes
    const startIdx = liveNodes.indexOf(startSeq)
    const endIdx = liveNodes.indexOf(endSeq)
    if (startIdx === -1) {
      throw new Error(
        `start seq ${startSeq} is not on the current working surface; call context(action="list") to see current seqs`,
      )
    }
    if (endIdx === -1) {
      throw new Error(
        `end seq ${endSeq} is not on the current working surface; call context(action="list") to see current seqs`,
      )
    }
    if (startIdx > endIdx) {
      throw new Error(
        `start seq ${startSeq} (position ${startIdx}) appears after end seq ${endSeq} (position ${endIdx}) on the current surface`,
      )
    }
    if (
      surfaceSnap.events.length !== liveNodes.length
      || surfaceSnap.events.some((event, index) => event.seq !== liveNodes[index])
    ) {
      throw new Error('working surface changed during inspection; retry context(action="list")')
    }

    // Enforce protected items (system prompt, developer messages, active request, active step).
    const protectedReasons = collectProtectedSurfaceReasons(surfaceSnap.events, turnBoundary)
    for (let i = startIdx; i <= endIdx; i += 1) {
      const seq = liveNodes[i]
      const reason = protectedReasons.get(seq)
      if (reason !== undefined) {
        throw new Error(
          `cannot replace seq ${seq} because it is protected (${reason}); select only completed exchanges`,
        )
      }
    }

    // Enforce tool-call / tool-result pairing balance on both edges.
    if (!toolPairingBalancedBefore(session, startSeq)) {
      throw new Error(
        `start seq ${startSeq} is not a balanced boundary (it would split an assistant tool-call/result exchange); call context(action="list") for valid balanced spans`,
      )
    }
    if (!toolPairingBalancedAfter(session, endSeq)) {
      throw new Error(
        `end seq ${endSeq} is not a balanced boundary (it would split a tool exchange or include the active step); call context(action="list") for valid balanced spans`,
      )
    }

    // Confirm compaction lock is free and we are inside an open turn.
    assertNoActiveCompactionFromRecords(records)
    if (turnBoundary.openTurnStartSeq === null || turnBoundary.lastTurn < 1) {
      throw new Error('context replace requires an active turn')
    }
    const ownerTurn = turnBoundary.lastTurn

    // Price the current surface via tokenMeter (both heuristic shadow price and route price).
    const beforeMeasurement = this.ctx.tokenMeter.measure(session)
    if (
      beforeMeasurement.nodes.length !== liveNodes.length
      || beforeMeasurement.nodes.some((node, index) => node.seq !== liveNodes[index])
    ) {
      throw new Error('token-meter surface is out of sync with the current session surface')
    }

    const selectedNodes = beforeMeasurement.nodes.slice(startIdx, endIdx + 1)
    const shadowedSeqs = selectedNodes.map((node) => node.seq)
    const shadowedTokenCount = selectedNodes.reduce((sum, node) => sum + node.heuristicTokens, 0)
    const shadowedRouteTokenCount = selectedNodes.reduce((sum, node) => sum + node.tokens, 0)

    const compactionId = CompactionId(randomUUID())
    const framedContent = frameContextNote(trimmedNote, {
      startSeq,
      endSeq,
      itemCount: shadowedSeqs.length,
      shadowedTokens: shadowedRouteTokenCount,
    })
    const checkpointMessage = createUserMessage({
      content: framedContent,
      source: compactCheckpointSource(compactionId),
    })

    const replacementTokens = this.ctx.tokenMeter.estimateMessage(checkpointMessage)
    if (replacementTokens >= shadowedRouteTokenCount) {
      const itemLabel = shadowedSeqs.length === 1 ? '1 item' : `${shadowedSeqs.length} items`
      throw new Error(
        `replacement note (~${replacementTokens} tokens including framing) is not smaller than the selected span (~${shadowedRouteTokenCount} tokens across ${itemLabel}); shorten the note or select a larger span`,
      )
    }

    const { provider, model } = resolveRouteAttribution(session, agent)
    const lifecycle = { compactionId, turn: ownerTurn }

    // Synchronous atomic-tick commit: start -> summary -> replace user/message -> end.
    const startEvent = session.append('compaction/start', lifecycle)
    let closing = false
    try {
      const summaryEvent = session.append('compaction/summary', {
        compactionId,
        summary: [{ type: 'text', text: trimmedNote }],
        shadowedRange: { start: startSeq, end: endSeq },
        shadowedSeqs: [...shadowedSeqs],
        shadowedTokenCount,
        provider,
        model,
      })
      const checkpointEvent = session.append('user/message', checkpointMessage, {
        surfaceOp: { op: 'replace', startSeq, endSeq },
        sourceEventSeqs: [startEvent.seq, summaryEvent.seq, ...shadowedSeqs],
      })
      closing = true
      const endEvent = session.append('compaction/end', lifecycle)
      const afterMeasurement = this.ctx.tokenMeter.measure(session)
      return {
        compactionId,
        startSeq: startEvent.seq,
        summarySeq: summaryEvent.seq,
        checkpointSeq: checkpointEvent.seq,
        endSeq: endEvent.seq,
        replacedRange: { start: startSeq, end: endSeq },
        shadowedSeqs,
        shadowedItemCount: shadowedSeqs.length,
        shadowedTokenCount,
        shadowedRouteTokenCount,
        replacementTokens,
        savedTokens: Math.max(0, shadowedRouteTokenCount - replacementTokens),
        surfaceItemsBefore: beforeMeasurement.nodes.length,
        surfaceItemsAfter: afterMeasurement.nodes.length,
        surfaceTokensBefore: beforeMeasurement.surfaceTokens,
        surfaceTokensAfter: afterMeasurement.surfaceTokens,
        totalTokensAfter: afterMeasurement.totalTokens,
      }
    } catch (error) {
      if (!closing) {
        try {
          session.append('compaction/end', { ...lifecycle, error: errorChain(error) })
        } catch {
          // Preserve the original failure while leaving any failed close detectable.
        }
      }
      throw error
    }
  }
}

export default FreehandCompactionEngine
