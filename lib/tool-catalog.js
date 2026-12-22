/** Grouped host catalog of model-facing DSH and MCP tools for the Freehand settings page. */

import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { SUBAGENT_TOOL_NAMES } from './tool-surface.js'

// Built-in shell and context tools are always on Freehand's surface; run_code is
// reserved and the subagent family has its own switch.
const BUILTIN_TOOL_NAMES = new Set(['bash', 'pwsh', 'context', 'run_code'])
const SUBAGENT_NAMES = new Set(SUBAGENT_TOOL_NAMES)

/**
 * Known DSH tool packages, ordered most specific first. Tools are grouped by
 * their owning package so the display name is the package name and the
 * description comes from that package's manifest. Unmatched tools fall back to
 * their own tool name.
 */
const PACKAGE_TOOL_FAMILIES = [
  { packageName: '@deepseek-ai/dsh-mcp-resources', names: ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] },
  { packageName: '@deepseek-ai/dsh-tool-agent-team', prefixes: ['team_task_'] },
  { packageName: '@deepseek-ai/dsh-tool-jobs', prefixes: ['job_'] },
  { packageName: '@deepseek-ai/dsh-tool-fs-search', names: ['glob', 'grep'] },
  { packageName: '@deepseek-ai/dsh-tool-fs', names: ['read', 'write', 'edit', 'read_image', 'apply_patch'] },
  { packageName: '@deepseek-ai/dsh-tool-web', prefixes: ['web_search', 'web_fetch'] },
  { packageName: '@deepseek-ai/dsh-tool-todo', names: ['todo_write'], prefixes: ['todo_'] },
  { packageName: '@deepseek-ai/dsh-tool-goal', names: ['create_goal', 'get_goal', 'update_goal'], prefixes: ['goal_'] },
  { packageName: '@deepseek-ai/dsh-tool-skill', names: ['skill'] },
  { packageName: '@deepseek-ai/dsh-tool-workflow', names: ['workflow'], prefixes: ['workflow_'] },
  { packageName: '@deepseek-ai/dsh-tool-terminal', prefixes: ['terminal_'] },
  { packageName: '@deepseek-ai/dsh-tool-session-control', names: ['session_send_message'] },
  { packageName: '@deepseek-ai/dsh-tool-workspace-dependencies', names: ['load_workspace_dependencies'] },
  { packageName: '@deepseek-ai/dsh-tool-schedule', prefixes: ['schedule_'] },
  { packageName: '@deepseek-ai/dsh-tool-ask-user', names: ['ask_user_question'], prefixes: ['ask_user_'] },
  { packageName: '@deepseek-ai/dsh-tool-cordis', prefixes: ['cordis_'] },
  { packageName: '@deepseek-ai/dsh-tool-present', names: ['present'] },
  { packageName: '@deepseek-ai/dsh-tool-document', prefixes: ['document_'] },
]

/** Extract the MCP server name from a `mcp__<server>__<tool>` public tool name. */
function mcpServerOf(name) {
  if (!name.startsWith('mcp__')) return undefined
  const rest = name.slice('mcp__'.length)
  const separator = rest.indexOf('__')
  return separator > 0 && separator + 2 < rest.length ? rest.slice(0, separator) : undefined
}

/** True when a tool belongs to one of the package family descriptors. */
function matchesFamily(tool, family) {
  return (family.names?.includes(tool.name) ?? false)
    || (family.prefixes?.some(prefix => tool.name.startsWith(prefix)) ?? false)
}

/** Normalize an array of rule strings: non-empty unique strings sorted for stable diffs. */
export function normalizeToolRules(value) {
  return [...new Set((Array.isArray(value) ? value : [])
    .filter(item => typeof item === 'string' && item.length > 0))]
    .sort((left, right) => left.localeCompare(right))
}

/**
 * Build summarized capability groups from live ToolDefinition entries.
 * Each group carries `displayName`, `description`, `toolCount`, and the internal
 * `tools` names used to compute allow rules (never rendered one by one).
 *
 * @param {readonly object[]} definitions - live tool definitions
 * @param {(packageName: string) => string | undefined} [packageDescriptionOf] - manifest description reader
 */
export function buildToolCatalog(definitions, packageDescriptionOf) {
  const mcpGroups = new Map()
  const dshTools = []
  for (const definition of definitions ?? []) {
    const name = definition?.name
    if (typeof name !== 'string' || !name || BUILTIN_TOOL_NAMES.has(name) || SUBAGENT_NAMES.has(name)) continue
    const server = mcpServerOf(name)
    if (server !== undefined) {
      let group = mcpGroups.get(server)
      if (group === undefined) {
        group = { server, descriptions: [], tools: [] }
        mcpGroups.set(server, group)
      }
      group.tools.push(name)
      if (typeof definition.description === 'string' && definition.description.trim()) {
        group.descriptions.push(definition.description.trim())
      }
    } else {
      dshTools.push(definition)
    }
  }

  const groups = []
  for (const group of [...mcpGroups.values()].sort((left, right) => left.server.localeCompare(right.server))) {
    groups.push({
      id: `mcp:${group.server}`,
      kind: 'mcp',
      displayName: `MCP server: ${group.server}`,
      server: group.server,
      description: `Tools provided by the ${group.server} MCP server.`,
      toolCount: group.tools.length,
      tools: group.tools.toSorted((left, right) => left.localeCompare(right)),
    })
  }

  const remaining = new Set(dshTools)
  for (const family of PACKAGE_TOOL_FAMILIES) {
    const members = [...remaining].filter(tool => matchesFamily(tool, family))
    if (members.length === 0) continue
    for (const tool of members) remaining.delete(tool)
    const tools = members.map(tool => tool.name).sort((left, right) => left.localeCompare(right))
    const fallbackDescription = typeof members[0]?.description === 'string' ? members[0].description : ''
    groups.push({
      id: `package:${family.packageName}`,
      kind: 'package',
      displayName: family.packageName,
      packageName: family.packageName,
      description: packageDescriptionOf?.(family.packageName) || fallbackDescription,
      toolCount: tools.length,
      tools,
    })
  }

  const singles = [...remaining].sort((left, right) => left.name.localeCompare(right.name))
  for (const tool of singles) {
    groups.push({
      id: `tool:${tool.name}`,
      kind: 'tool',
      displayName: tool.name,
      description: typeof tool.description === 'string' ? tool.description : '',
      toolCount: 1,
      tools: [tool.name],
    })
  }

  return { groups }
}

/** Return whether a summarized group is currently selected by the saved rules. */
export function isGroupSelected(group, additionalTools) {
  if (!group || !Array.isArray(group.tools) || group.tools.length === 0) return false
  const rules = new Set(Array.isArray(additionalTools) ? additionalTools : [])
  if (group.kind === 'mcp') {
    return rules.has('mcp__*')
      || rules.has(`mcp__${group.server}__*`)
      || group.tools.every(name => rules.has(name))
  }
  return group.tools.every(name => rules.has(name))
}

/**
 * Toggle one summarized group inside the `additionalTools` rule list.
 * MCP server groups persist a dynamic `mcp__<server>__*` prefix rule; package and
 * single-tool groups persist their current concrete tool names. Legacy `mcp__*`
 * expands into per-server prefixes only when one server is unchecked.
 */
export function applyGroupSelection(additionalTools, groups, groupId, checked) {
  const target = (groups ?? []).find(group => group.id === groupId)
  const current = new Set(normalizeToolRules(additionalTools))
  if (target === undefined) return [...current]

  if (target.kind === 'mcp') {
    const prefix = `mcp__${target.server}__*`
    current.delete(prefix)
    for (const name of target.tools) current.delete(name)
    if (checked) {
      current.add(prefix)
    } else if (current.has('mcp__*')) {
      current.delete('mcp__*')
      for (const other of groups) {
        if (other.kind === 'mcp' && other.id !== groupId) current.add(`mcp__${other.server}__*`)
      }
    }
    return normalizeToolRules([...current])
  }

  for (const name of target.tools) current.delete(name)
  if (checked) {
    for (const name of target.tools) current.add(name)
  }
  return normalizeToolRules([...current])
}

/** Read a package's manifest `description` without evaluating plugin code. */
export function readPackageDescription(ctx, packageName) {
  const anchors = []
  if (typeof ctx?.baseUrl === 'string' && ctx.baseUrl) anchors.push(ctx.baseUrl)
  try {
    const packages = ctx?.get?.('pluginPackages')
    if (packages !== undefined && typeof packages.packageOf === 'function') {
      for (const anchor of anchors) {
        const found = packages.packageOf(packageName, anchor)
        if (found?.manifestPath !== undefined) {
          const manifest = JSON.parse(readFileSync(found.manifestPath, 'utf8'))
          if (typeof manifest.description === 'string' && manifest.description.trim()) return manifest.description
        }
      }
    }
  } catch {
    // Fall through to createRequire resolution below.
  }
  for (const anchor of [...anchors, import.meta.url]) {
    try {
      const require = createRequire(anchor)
      const manifestPath = require.resolve(`${packageName}/package.json`)
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
      if (typeof manifest.description === 'string' && manifest.description.trim()) return manifest.description
    } catch {
      // Try the next anchor.
    }
  }
  return undefined
}

/** Remote service used by the browser settings page. */
export class FreehandToolCatalogService extends TypertRemoteService {
  static inject = ['tools']

  constructor(ctx) {
    super(ctx, 'freehandTools')
  }

  catalog() {
    try {
      const definitions = typeof this.ctx.tools.getAll === 'function'
        ? this.ctx.tools.getAll()
        : this.ctx.tools.definitions()
      return buildToolCatalog(definitions, packageName => readPackageDescription(this.ctx, packageName))
    } catch {
      return { groups: [] }
    }
  }
}

// Apply the standard Typert Remote decorator without requiring a build step.
const remoteInitializers = []
Remote(FreehandToolCatalogService.prototype.catalog, {
  kind: 'method',
  name: 'catalog',
  static: false,
  private: false,
  access: {
    has: object => 'catalog' in object,
    get: object => object.catalog,
  },
  metadata: undefined,
  addInitializer: initializer => remoteInitializers.push(initializer),
})
for (const initializer of remoteInitializers) {
  initializer.call(Object.create(FreehandToolCatalogService.prototype))
}
