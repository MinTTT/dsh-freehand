window.__ModuleLoader__.load({
  id: `@minttttt/dsh-freehand`,
  factory: require => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: `Module` })
    const react = require(`react`)
    const primitives = require(`@deepseek-ai/dsh-client-ui-primitives/client`)
    const h = react.createElement
    const { useEffect, useMemo, useRef, useState, useSyncExternalStore } = react
    const { Checkbox, SettingsForm, Switch } = primitives
    const NS = `settings.freehand`
    const BUNDLE_KEY = `@minttttt/dsh-freehand`
    const MCP_PATTERN = `mcp__*`

    const en = {
      title: `Freehand`,
      description: `Choose which capabilities the Freehand preset may use.`,
      enableSubagents: `Enable subagents`,
      enableSubagentsHint: `Expose the complete delegation tool family to the Freehand agent.`,
      additionalTools: `Expose additional tools`,
      additionalToolsHint: `Select MCP server tools or enter model-facing tool names separated by commas.`,
      mcpTools: `MCP server tools`,
      mcpToolsHint: `Expose tools whose names start with mcp__ from every connected MCP server.`,
      otherTools: `Other tool names`,
      otherToolsHint: `For example, mcp__browser__search.`,
      save: `Save`,
      saving: `Saving…`,
      saveFailed: `The deployment did not accept these values; they were left for you to correct.`,
      readOnly: `This deployment stores settings read-only.`,
      unavailable: `This plugin is not loaded, so it cannot be configured right now.`,
    }

    const zh = {
      title: `Freehand`,
      description: `选择 Freehand 预设可以使用的能力。`,
      enableSubagents: `启用子智能体`,
      enableSubagentsHint: `向 Freehand 智能体暴露完整的委派工具组。`,
      additionalTools: `暴露其他工具`,
      additionalToolsHint: `选择 MCP 服务器工具，或输入模型可见的工具名。`,
      mcpTools: `MCP 服务器工具`,
      mcpToolsHint: `暴露所有已连接 MCP 服务器中以 mcp__ 开头的工具。`,
      otherTools: `其他工具名`,
      otherToolsHint: `例如 mcp__browser__search。`,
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

    function snapshotOf(state) {
      const value = state?.value ?? {}
      return {
        enableSubagents: value.enableSubagents === true,
        additionalTools: Array.isArray(value.additionalTools) ? [...value.additionalTools] : [],
      }
    }

    function parseNames(text) {
      return [...new Set(text.split(`,`).map(value => value.trim()).filter(Boolean))]
    }

    function Row({ label, hint, children }) {
      return h(`div`, {
        style: {
          display: `flex`,
          justifyContent: `space-between`,
          alignItems: `center`,
          gap: `16px`,
          padding: `12px 0`,
        },
      },
      h(`div`, { style: { minWidth: 0 } },
        h(`div`, {
          style: {
            fontSize: `13px`,
            fontWeight: 500,
            color: `var(--dsw-alias-label-primary)`,
          },
        }, label),
        hint === undefined ? null : h(`p`, {
          style: {
            margin: `4px 0 0`,
            fontSize: `12px`,
            lineHeight: 1.5,
            color: `var(--dsw-alias-label-tertiary)`,
          },
        }, hint),
      ), children)
    }

    function FreehandCard(props) {
      const form = props.form ?? props.fallbackForm
      const formState = useFormState(form)
      const initial = snapshotOf(formState)
      const [baseline, setBaseline] = useState(initial)
      const [draft, setDraft] = useState(initial)
      const [saving, setSaving] = useState(false)
      const [failed, setFailed] = useState(false)
      const revision = formState.revision
      const lastRevision = useRef(revision)
      const dirty = draft.enableSubagents !== baseline.enableSubagents
        || JSON.stringify(draft.additionalTools) !== JSON.stringify(baseline.additionalTools)

      useEffect(() => {
        if (revision === lastRevision.current) return
        lastRevision.current = revision
        if (!dirty && form) {
          const next = snapshotOf(formState)
          setBaseline(next)
          setDraft(next)
          setFailed(false)
        }
      }, [revision, dirty, form, formState])

      if (props.view === `summary`) return props.t(`description`)

      const available = formState.status === `ready`
      const writable = available && formState.writable
      const mcpChecked = draft.additionalTools.includes(MCP_PATTERN)
      const otherTools = draft.additionalTools.filter(name => name !== MCP_PATTERN)
      const setDraftValue = update => {
        setFailed(false)
        setDraft(previous => typeof update === `function` ? update(previous) : update)
      }
      const onMcpChange = checked => {
        setDraftValue(previous => ({
          ...previous,
          additionalTools: checked
            ? [...new Set([...previous.additionalTools, MCP_PATTERN])]
            : previous.additionalTools.filter(name => name !== MCP_PATTERN),
        }))
      }
      const onOtherToolsChange = event => {
        const names = parseNames(event.currentTarget.value).filter(name => name !== MCP_PATTERN)
        setDraftValue(previous => ({
          ...previous,
          additionalTools: mcpChecked ? [...new Set([MCP_PATTERN, ...names])] : names,
        }))
      }
      const onSave = async () => {
        if (!form || !dirty || saving || !writable) return
        setSaving(true)
        setFailed(false)
        try {
          const accepted = await form.mutate([
            { op: `set`, path: [`enableSubagents`], value: draft.enableSubagents },
            { op: `set`, path: [`additionalTools`], value: draft.additionalTools },
          ], formState.revision)
          if (accepted) {
            const next = snapshotOf(readFormState(form))
            setBaseline(next)
            setDraft(next)
          } else {
            setFailed(true)
          }
        } catch {
          setFailed(true)
        } finally {
          setSaving(false)
        }
      }
      const onDiscard = () => {
        setFailed(false)
        setDraft(baseline)
      }
      const state = { available, writable, dirty, invalid: false, saving, failed }
      const controls = h(`div`, null,
        h(Row, {
          label: props.t(`enableSubagents`),
          hint: props.t(`enableSubagentsHint`),
          children: h(Switch, {
            checked: draft.enableSubagents,
            onChange: checked => setDraftValue(previous => ({ ...previous, enableSubagents: checked })),
            label: props.t(`enableSubagents`),
            disabled: !writable || saving,
          }),
        }),
        h(`div`, {
          style: {
            borderTop: `1px solid var(--dsw-alias-border-l2)`,
            paddingTop: `4px`,
          },
        },
        h(`h4`, {
          style: {
            margin: `12px 0 4px`,
            fontSize: `14px`,
            fontWeight: 500,
            color: `var(--dsw-alias-label-primary)`,
          },
        }, props.t(`additionalTools`)),
        h(`p`, {
          style: {
            margin: `0 0 4px`,
            fontSize: `12px`,
            lineHeight: 1.5,
            color: `var(--dsw-alias-label-tertiary)`,
          },
        }, props.t(`additionalToolsHint`)),
        h(Row, {
          label: props.t(`mcpTools`),
          hint: props.t(`mcpToolsHint`),
          children: h(Checkbox, {
            checked: mcpChecked,
            onChange: onMcpChange,
            label: props.t(`mcpTools`),
            disabled: !writable || saving,
          }),
        }),
        h(`label`, {
          style: {
            display: `flex`,
            flexDirection: `column`,
            gap: `6px`,
            padding: `12px 0`,
          },
        },
        h(`span`, {
          style: {
            fontSize: `13px`,
            fontWeight: 500,
            color: `var(--dsw-alias-label-primary)`,
          },
        }, props.t(`otherTools`)),
        h(`input`, {
          type: `text`,
          value: otherTools.join(`, `),
          disabled: !writable || saving,
          placeholder: `mcp__browser__search`,
          onChange: onOtherToolsChange,
          style: {
            boxSizing: `border-box`,
            width: `100%`,
            height: `34px`,
            padding: `0 10px`,
            border: `.5px solid var(--dsw-alias-border-l4)`,
            borderRadius: `var(--dsw-radius-md)`,
            background: `var(--dsw-alias-bg-layer-3)`,
            color: `var(--dsw-alias-label-primary)`,
            font: `inherit`,
            fontSize: `13px`,
          },
        }),
        h(`span`, {
          style: {
            fontSize: `12px`,
            lineHeight: 1.5,
            color: `var(--dsw-alias-label-tertiary)`,
          },
        }, props.t(`otherToolsHint`)),
        ),
        ),
      )
      return h(SettingsForm, {
        labels: labels(props.t),
        state,
        onSave,
        onDiscard,
        children: controls,
      })
    }

    const inject = [`slots`, `locale`, `configForms`]
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      const settingsForm = ctx.configForms.get(`freehand-settings`)
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), `freehand settings dictionaries`)
      ctx.effect(() => ctx.slots.inject(`plugins.bundle.config`, () => ctx.slots.register({
        name: `plugins.bundle.config`,
        key: BUNDLE_KEY,
        locale: NS,
        inject: () => ({ fallbackForm: settingsForm }),
      }, FreehandCard)), `freehand settings card`)
    }

    exports.NS = NS
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
});
