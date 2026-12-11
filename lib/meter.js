/**
 * Concise Freehand context meter formatting and optional shell status line.
 *
 * @module @minttttt/dsh-freehand/meter
 */

import { createToolResultMessage } from '@deepseek-ai/dsh-llm'

/**
 * Matches the canonical trailing shell failure/signal markers parsed by both
 * Host (`@deepseek-ai/dsh-shell/render`) and Web UI (`terminal-card-model.ts`).
 */
const TRAILING_SHELL_STATUS_RE = /\n(?:\[killed by signal: [^\]\n]+\]|\[exit code: (?:-?\d+|null)\])$/

/** Format an integer with thousands separators. */
export function formatCount(value) {
  return Math.max(0, Math.round(value)).toLocaleString('en-US')
}

/**
 * Snapshot the session's current context meter using `ctx.tokenMeter`.
 * Never makes a model call; replays or reads cached session projections.
 *
 * Optionally accepts `{ extraTokens, extraItems }` to include a pending
 * tool result during `tools/post-execute` before `settlement.commit()`
 * appends it to the session log.
 */
export function snapshotContextMeter(tokenMeter, session, pending = undefined) {
  const measurement = tokenMeter.measure(session)
  const pressure = tokenMeter.contextPressure(session)
  const extraTokens = Math.max(0, pending?.extraTokens ?? 0)
  const extraItems = Math.max(0, pending?.extraItems ?? 0)
  const surfaceItems = measurement.nodes.length + extraItems
  const surfaceTokens = measurement.surfaceTokens + extraTokens
  const estimatedTotalTokens = measurement.totalTokens + extraTokens
  const effectiveTokens = estimatedTotalTokens
  const contextWindow = pressure.contextWindow
  const occupancyPct = contextWindow && contextWindow > 0
    ? Number(((effectiveTokens / contextWindow) * 100).toFixed(1))
    : undefined

  return {
    surfaceItems,
    surfaceTokens,
    estimatedTotalTokens,
    ...(pressure.pressureTokens !== undefined ? { pressureTokens: pressure.pressureTokens } : {}),
    effectiveTokens,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(occupancyPct !== undefined ? { occupancyPct } : {}),
  }
}

/** Render a single compact status line suitable for tool results. */
export function formatStatusLine(meter) {
  const tokensPart = meter.contextWindow
    ? `~${formatCount(meter.effectiveTokens)} / ${formatCount(meter.contextWindow)} tokens (${meter.occupancyPct}%)`
    : `~${formatCount(meter.effectiveTokens)} tokens`
  const itemLabel = meter.surfaceItems === 1 ? '1 surface item' : `${meter.surfaceItems} surface items`
  return `[freehand] context ${tokensPart} | ${itemLabel}`
}

/**
 * Append one status line to a tool's text content without mutating the original
 * content array, disturbing non-text blocks, or displacing a canonical trailing
 * shell `[exit code: N]` / `[killed by signal: X]` marker.
 */
export function appendStatusLine(content, statusLine) {
  const blocks = Array.isArray(content) ? content.map((block) => ({ ...block })) : []
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (blocks[i]?.type === 'text') {
      const existing = blocks[i].text ?? ''
      const trailing = TRAILING_SHELL_STATUS_RE.exec(existing)
      if (trailing) {
        const body = existing.slice(0, trailing.index)
        const marker = trailing[0]
        const sep = body.length === 0 ? '' : (body.endsWith('\n') ? '\n' : '\n\n')
        blocks[i] = { ...blocks[i], text: `${body}${sep}${statusLine}${marker}` }
        return blocks
      }
      const sep = existing.length === 0 || existing.endsWith('\n') ? '\n' : '\n\n'
      blocks[i] = { ...blocks[i], text: `${existing}${sep}${statusLine}` }
      return blocks
    }
  }
  blocks.push({ type: 'text', text: statusLine })
  return blocks
}

/**
 * Register a preset-scoped `tools/post-execute` waterfall listener that adds
 * Freehand's one-line context meter to shell tool outputs so the model can see
 * context growth (including the shell output it is attached to) before deciding
 * whether to inspect or shorten history.
 */
export function registerStatusLineMeter(ctx) {
  return ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (!exec.agent || exec.name === 'context') return decision
    if (decision.kind !== 'accept' || decision.value !== undefined) return decision

    try {
      const baseContent = decision.content ?? result.content
      const pendingMessage = createToolResultMessage({
        callId: exec.callId,
        content: baseContent,
        isError: Boolean(result.isError),
      })
      const pendingTokens = ctx.tokenMeter.estimateMessage(pendingMessage)
      const meter = snapshotContextMeter(ctx.tokenMeter, exec.agent.session, {
        extraTokens: pendingTokens,
        extraItems: 1,
      })
      return {
        ...decision,
        content: appendStatusLine(baseContent, formatStatusLine(meter)),
      }
    } catch {
      // Never break a completed tool result because of an auxiliary meter read.
      return decision
    }
  })
}
