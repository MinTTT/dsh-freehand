window.__ModuleLoader__.load({
  id: `@minttttt/dsh-freehand`,
  factory: require => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: `Module` })
    const react = require(`react`)
    const primitives = require(`@deepseek-ai/dsh-client-ui-primitives/client`)
    const h = react.createElement
    const { useEffect, useMemo, useState, useSyncExternalStore } = react
    const { SettingsForm, Switch } = primitives
    const NS = `settings.freehand`
    const SECTION_ID = `freehand-settings`
    const ROW_CONFIG_KEY = `@minttttt/dsh-freehand#freehand-settings`

    // Self-contained Remote contribution for freehandTools/catalog so the
    // browser bundle mounts it without requiring a second module artifact.
    const catalogDescriptor = {
      id: `@minttttt/dsh-freehand#freehandTools/catalog`,
      service: `freehandTools`,
      namespace: `freehandTools`,
      method: `catalog`,
      invocation: { kind: `direct` },
      parameters: [],
      result: {
        mode: `strict`,
        typeSymbol: `@minttttt/dsh-freehand#freehandTools/catalog:result`,
        create: () => ({ parse: value => value }),
        jsonSchemaError: `freehand catalog is validated by the host service`,
      },
      input: () => ({
        create: () => ({ parse: value => value }),
        jsonSchema: { type: `object`, properties: {}, required: [], additionalProperties: false },
      }),
      invoke: remote => remote.freehandTools.catalog(),
    }
    const TYPERT_REMOTE = {
      package: `@minttttt/dsh-freehand`,
      descriptors: [catalogDescriptor],
      methods: { [`freehandTools/catalog`]: catalogDescriptor },
    }

    const switches = [`enableSubagents`, `enablePlan`, `enableGoal`]

    const en = {
      navTitle: `Freehand`,
      heading: `Freehand settings`,
      description: `Choose features, tools and MCP servers for both Freehand and Freehand PTC.`,
      enableSubagents: `Enable subagents`,
      enableSubagentsHint: `Let agents delegate work to subagents.`,
      enablePlan: `Enable plan mode`,
      enablePlanHint: `Use /plan to review a proposed plan before implementation.`,
      enableGoal: `Enable goals`,
      enableGoalHint: `Use /goal or let the agent set a long-running goal from your request. Work can continue automatically across turns.`,
      additionalTools: `Additional tools and MCP servers`,
      additionalToolsHint: `Grouped by package or MCP server. Selecting a group exposes its tools; individual tool names are not listed.`,
      toolUnit: `tool`,
      toolsUnit: `tools`,
      catalogLoading: `Discovering available tools…`,
      catalogUnavailable: `Available tools could not be loaded from the host.`,
      noTools: `No additional tools are currently available to expose.`,
      save: `Save`,
      saving: `Saving…`,
      saveFailed: `The deployment did not accept these values; they were left for you to correct.`,
      readOnly: `This deployment stores settings read-only.`,
      unavailable: `This plugin is not loaded, so it cannot be configured right now.`,
    }

    const zh = {
      navTitle: `Freehand`,
      heading: `Freehand 设置`,
      description: `为 Freehand 和 Freehand PTC 两个预设选择功能、工具和 MCP 服务。`,
      enableSubagents: `启用子智能体`,
      enableSubagentsHint: `允许智能体将工作委派给子智能体。`,
      enablePlan: `启用计划模式`,
      enablePlanHint: `使用 /plan 在实施前审阅并批准计划。`,
      enableGoal: `启用目标`,
      enableGoalHint: `使用 /goal 设置长期目标，或让智能体根据你的请求设置目标。智能体可跨轮次自动继续工作。`,
      additionalTools: `其他工具与 MCP 服务`,
      additionalToolsHint: `按包或 MCP 服务归类显示。勾选一组即开放其中的工具，不逐一列出单个工具。`,
      toolUnit: `个工具`,
      toolsUnit: `个工具`,
      catalogLoading: `正在发现可用工具…`,
      catalogUnavailable: `无法从宿主加载可用工具。`,
      noTools: `当前没有可开放的其他工具。`,
      save: `保存`,
      saving: `保存中…`,
      saveFailed: `本部署没有接受这些值，已保留供你修改。`,
      readOnly: `本部署的设置为只读。`,
      unavailable: `该插件当前未加载，暂时无法配置。`,
    }

    function labels(t) {
      return {
        unavailable: t(`unavailable`),
        readOnly: t(`readOnly`),
        saveFailed: t(`saveFailed`),
        save: t(`save`),
        saving: t(`saving`),
      }
    }

    const UNAVAILABLE_FORM_STATE = {
      status: `unavailable`,
      value: undefined,
      revision: undefined,
      writable: false,
    }

    function readFormState(form) {
      if (typeof form?.getSnapshot === `function`) return form.getSnapshot()
      return form?.state ?? UNAVAILABLE_FORM_STATE
    }

    function useFormState(form) {
      const subscribe = useMemo(() => {
        if (typeof form?.subscribe !== `function`) return () => () => {}
        return listener => form.subscribe(listener)
      }, [form])
      const getSnapshot = useMemo(() => () => readFormState(form), [form])
      return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    function normalizeRules(value) {
      return [...new Set((Array.isArray(value) ? value : [])
        .filter(item => typeof item === `string` && item.length > 0))]
        .sort((left, right) => left.localeCompare(right))
    }

    function snapshotOf(state) {
      const value = state?.value ?? {}
      return {
        ...Object.fromEntries(switches.map(key => [key, value[key] === true])),
        additionalTools: normalizeRules(value.additionalTools),
      }
    }

    function isGroupSelected(group, additionalTools) {
      if (!group || !Array.isArray(group.tools) || group.tools.length === 0) return false
      const rules = new Set(Array.isArray(additionalTools) ? additionalTools : [])
      if (group.kind === `mcp`) {
        return rules.has(`mcp__*`)
          || rules.has(`mcp__` + group.server + `__*`)
          || group.tools.every(name => rules.has(name))
      }
      return group.tools.every(name => rules.has(name))
    }

    function applyGroupSelection(additionalTools, groups, groupId, checked) {
      const target = (groups ?? []).find(group => group.id === groupId)
      const current = new Set(normalizeRules(additionalTools))
      if (target === undefined) return [...current]
      if (target.kind === `mcp`) {
        const prefix = `mcp__` + target.server + `__*`
        current.delete(prefix)
        for (const name of target.tools) current.delete(name)
        if (checked) {
          current.add(prefix)
        } else if (current.has(`mcp__*`)) {
          current.delete(`mcp__*`)
          for (const other of groups) {
            if (other.kind === `mcp` && other.id !== groupId) current.add(`mcp__` + other.server + `__*`)
          }
        }
        return normalizeRules([...current])
      }
      for (const name of target.tools) current.delete(name)
      if (checked) {
        for (const name of target.tools) current.add(name)
      }
      return normalizeRules([...current])
    }

    function GroupRow({ group, checked, disabled, onChange, countText }) {
      return h(`label`, {
        style: {
          display: `grid`,
          gridTemplateColumns: `auto minmax(0, 1fr) auto`,
          alignItems: `start`,
          columnGap: `10px`,
          padding: `10px 4px`,
          borderRadius: `var(--dsw-radius-md)`,
          cursor: disabled ? `default` : `pointer`,
        },
      },
      h(`input`, {
        type: `checkbox`,
        checked,
        disabled,
        onChange: event => onChange(event.currentTarget.checked),
        'aria-label': group.displayName,
        style: { margin: `2px 0 0`, width: `15px`, height: `15px`, cursor: `inherit` },
      }),
      h(`div`, { style: { minWidth: 0 } },
        h(`div`, {
          style: {
            fontSize: `13px`,
            fontWeight: 500,
            lineHeight: 1.4,
            color: `var(--dsw-alias-label-primary)`,
            overflowWrap: `anywhere`,
          },
        }, group.displayName),
        group.description ? h(`div`, {
          style: {
            marginTop: `3px`,
            fontSize: `12px`,
            lineHeight: 1.45,
            color: `var(--dsw-alias-label-tertiary)`,
          },
        }, group.description) : null,
      ),
      group.toolCount !== undefined ? h(`span`, {
        style: {
          fontSize: `11px`,
          lineHeight: 1.6,
          color: `var(--dsw-alias-label-tertiary)`,
          whiteSpace: `nowrap`,
        },
      }, countText(group.toolCount)) : null,
      )
    }

    function FeatureSwitchRow({ id, title, hint, ...switchProps }) {
      const hintId = `freehand-setting-${id}-hint`
      return h(`div`, {
        style: {
          display: `flex`,
          justifyContent: `space-between`,
          alignItems: `center`,
          gap: `16px`,
          padding: `10px 0`,
          borderBottom: `1px solid var(--dsw-alias-border-l2)`,
        },
      },
      h(`div`, { style: { minWidth: 0 } },
        h(`div`, { style: { fontSize: `13px`, fontWeight: 500, color: `var(--dsw-alias-label-primary)` } }, title),
        h(`div`, { id: hintId, style: { marginTop: `3px`, fontSize: `12px`, color: `var(--dsw-alias-label-tertiary)` } }, hint),
      ),
      h(Switch, { ...switchProps, describedBy: hintId }))
    }

    function FreehandSettingsPage(props) {
      const form = props.form
      const formState = useFormState(form)
      const hostValues = snapshotOf(formState)
      const [draft, setDraft] = useState(null)
      const [saving, setSaving] = useState(false)
      const [failed, setFailed] = useState(false)
      const [catalogState, setCatalogState] = useState({ status: `loading`, groups: [] })
      const dirty = draft !== null && (
        switches.some(key => draft[key] !== hostValues[key])
        || JSON.stringify(draft.additionalTools) !== JSON.stringify(hostValues.additionalTools)
      )
      const values = dirty && draft ? draft : hostValues

      // Once a saved draft lands on the host, release it so future host changes follow live.
      useEffect(() => {
        if (draft !== null && !dirty && !saving) setDraft(null)
      }, [draft, dirty, saving])

      useEffect(() => {
        let cancelled = false
        const load = async () => {
          if (typeof props.catalog?.catalog !== `function`) {
            setCatalogState({ status: `error`, groups: [] })
            return
          }
          setCatalogState({ status: `loading`, groups: [] })
          try {
            const response = await props.catalog.catalog()
            if (cancelled) return
            if (response?.ok === false) {
              setCatalogState({ status: `error`, groups: [] })
              return
            }
            const value = response?.ok === true ? response.value : response
            setCatalogState({
              status: `ready`,
              groups: Array.isArray(value?.groups) ? value.groups : [],
            })
          } catch {
            if (!cancelled) setCatalogState({ status: `error`, groups: [] })
          }
        }
        void load()
        return () => { cancelled = true }
      }, [props.catalog])

      if (props.view === `summary`) return props.t(`description`)

      const available = formState.status === `ready`
      const writable = available && formState.writable
      const setDraftValue = update => {
        setFailed(false)
        setDraft(update)
      }
      const onGroupChange = (groupId, checked) => {
        setDraftValue({ ...values, additionalTools: applyGroupSelection(values.additionalTools, catalogState.groups, groupId, checked) })
      }
      const onSave = async () => {
        if (!form || !dirty || saving || !writable) return
        setSaving(true)
        setFailed(false)
        try {
          const accepted = await form.mutate([
            ...switches.map(key => ({ op: `set`, path: [key], value: values[key] })),
            { op: `set`, path: [`additionalTools`], value: normalizeRules(values.additionalTools) },
          ], formState.revision)
          if (!accepted) setFailed(true)
        } catch {
          setFailed(true)
        } finally {
          setSaving(false)
        }
      }
      const onDiscard = () => {
        setFailed(false)
        setDraft(null)
      }
      const state = { available, writable, dirty, invalid: false, saving, failed }
      const t = props.t

      const controls = h(`div`, null,
        h(`h3`, {
          style: {
            margin: `0 0 6px`,
            fontSize: `15px`,
            fontWeight: 600,
            color: `var(--dsw-alias-label-primary)`,
          },
        }, t(`heading`)),
        h(`p`, {
          style: {
            margin: `0 0 12px`,
            fontSize: `12px`,
            lineHeight: 1.5,
            color: `var(--dsw-alias-label-tertiary)`,
          },
        }, t(`description`)),
        switches.map(key => h(FeatureSwitchRow, {
          key,
          id: key,
          title: t(key),
          hint: t(key + `Hint`),
          checked: values[key],
          onChange: checked => setDraftValue({ ...values, [key]: checked }),
          label: t(key),
          disabled: !writable || saving,
        })),
        h(`div`, { style: { paddingTop: `10px` } },
          h(`h4`, {
            style: {
              margin: `4px 0`,
              fontSize: `13px`,
              fontWeight: 600,
              color: `var(--dsw-alias-label-primary)`,
            },
          }, t(`additionalTools`)),
          h(`p`, {
            style: {
              margin: `0`,
              fontSize: `12px`,
              lineHeight: 1.5,
              color: `var(--dsw-alias-label-tertiary)`,
            },
          }, t(`additionalToolsHint`)),
          catalogState.status === `loading`
            ? h(`p`, { role: `status`, style: { margin: `10px 0`, fontSize: `12px`, color: `var(--dsw-alias-label-tertiary)` } }, t(`catalogLoading`))
            : catalogState.status === `error`
              ? h(`p`, { role: `alert`, style: { margin: `10px 0`, fontSize: `12px`, color: `var(--dsw-alias-state-error-primary)` } }, t(`catalogUnavailable`))
              : catalogState.groups.length === 0
                ? h(`p`, { style: { margin: `10px 0`, fontSize: `12px`, color: `var(--dsw-alias-label-tertiary)` } }, t(`noTools`))
                : h(`div`, {
                  style: {
                    marginTop: `8px`,
                    padding: `4px 8px`,
                    border: `.5px solid var(--dsw-alias-border-l2)`,
                    borderRadius: `var(--dsw-radius-lg)`,
                  },
                },
                catalogState.groups.map(group => h(GroupRow, {
                  key: group.id,
                  group,
                  checked: isGroupSelected(group, values.additionalTools),
                  disabled: !writable || saving,
                  onChange: checked => onGroupChange(group.id, checked),
                  countText: count => count + ` ` + (count === 1 ? t(`toolUnit`) : t(`toolsUnit`)),
                }))),
        ),
      )

      return h(SettingsForm, {
        labels: labels(t),
        state,
        onSave,
        onDiscard,
        children: controls,
      })
    }

    const inject = [`slots`, `locale`, `configForms`, `remote`]
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      const settingsForm = ctx.configForms.get(`freehand-settings`)
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), `freehand settings dictionaries`)

      const transport = ctx.plugin(async owner => {
        await owner.remote.$mount(TYPERT_REMOTE)
      })
      const ui = ctx.inject([`slots`, `remote.freehandTools`], scope => {
        const groupsApi = scope.remote.freehandTools
        // DSH Settings modal sidebar entry; renders via settings.section / settings.section.view.
        scope.slots.inject(`settings.section`, () => scope.slots.register({
          name: `settings.section`,
          id: SECTION_ID,
          order: 24,
          label: () => t(`navTitle`),
          locale: NS,
          inject: () => ({ form: settingsForm, catalog: groupsApi }),
        }, FreehandSettingsPage))

        // Row on the Freehand bundle detail page: clickable title + chevron jumps
        // to the row's own settings page, on both DSH 0.2.2 and 0.3.x.
        scope.slots.inject(`plugins.row.config`, () => scope.slots.register({
          name: `plugins.row.config`,
          key: ROW_CONFIG_KEY,
          locale: NS,
          inject: () => ({ form: settingsForm, catalog: groupsApi }),
        }, FreehandSettingsPage))
      })

      ctx.effect(() => async () => {
        await ui.dispose()
        await transport.dispose()
      }, `freehand settings remote and pages`)
    }

    exports.NS = NS
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
});
