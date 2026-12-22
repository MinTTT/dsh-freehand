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
    const LEGACY_MCP_PATTERN = `mcp__*`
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
    const en = {
      title: `Freehand`,
      description: `Choose which capabilities the Freehand preset may use.`,
      enableSubagents: `Enable subagents`,
      enableSubagentsHint: `Expose the complete delegation tool family to the Freehand agent.`,
      additionalTools: `Additional tools`,
      additionalToolsHint: `Choose from the tools currently provided by this DSH deployment.`,
      catalogLoading: `Discovering available tools…`,
      catalogUnavailable: `Available tools could not be discovered. Reload the page to try again.`,
      noTools: `No additional tools are currently available.`,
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
      additionalTools: `其他工具`,
      additionalToolsHint: `从当前 DSH 部署提供的工具中选择。`,
      catalogLoading: `正在发现可用工具…`,
      catalogUnavailable: `无法发现可用工具，请重新加载页面后重试。`,
      noTools: `当前没有其他可用工具。`,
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

    function normalizeNames(value) {
      return [...new Set((Array.isArray(value) ? value : [])
        .filter(name => typeof name === `string` && name.length > 0))]
        .sort((left, right) => left.localeCompare(right))
    }

    function snapshotOf(state) {
      const value = state?.value ?? {}
      return {
        enableSubagents: value.enableSubagents === true,
        additionalTools: normalizeNames(value.additionalTools),
      }
    }

    function groupTools(catalog) {
      return (catalog?.groups ?? []).flatMap(group => Array.isArray(group.tools)
        ? group.tools.map(tool => ({ ...tool, groupId: group.id, groupLabel: group.label }))
        : [])
    }

    function selectedNames(value, tools) {
      const selected = new Set(normalizeNames(value).filter(name => name !== LEGACY_MCP_PATTERN))
      if (selected.has(LEGACY_MCP_PATTERN)) selected.delete(LEGACY_MCP_PATTERN)
      if (normalizeNames(value).includes(LEGACY_MCP_PATTERN)) {
        for (const tool of tools) {
          if (tool.name.startsWith(`mcp__`)) selected.add(tool.name)
        }
      }
      return selected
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

    function ToolOption({ tool, checked, disabled, onChange }) {
      return h(`div`, {
        style: {
          display: `grid`,
          gridTemplateColumns: `auto minmax(0, 1fr)`,
          alignItems: `start`,
          columnGap: `8px`,
          padding: `7px 6px`,
          borderRadius: `var(--dsw-radius-md)`,
          cursor: disabled ? `default` : `pointer`,
        },
      },
      h(Checkbox, {
        checked,
        onChange,
        label: tool.name,
        disabled,
      }),
      h(`div`, { style: { minWidth: 0 } },
        h(`div`, {
          style: {
            color: `var(--dsw-alias-label-primary)`,
            fontFamily: `var(--ds-font-family-code)`,
            fontSize: `12px`,
            overflowWrap: `anywhere`,
          },
        }, tool.name),
        tool.description ? h(`div`, {
          style: {
            marginTop: `2px`,
            color: `var(--dsw-alias-label-tertiary)`,
            fontSize: `11px`,
            lineHeight: 1.4,
          },
        }, tool.description) : null,
      ))
    }

    function ToolCatalog({ catalogState, selected, disabled, onChange, t }) {
      if (catalogState.status === `loading`) {
        return h(`p`, {
          role: `status`,
          style: { margin: `10px 0`, fontSize: `12px`, color: `var(--dsw-alias-label-tertiary)` },
        }, t(`catalogLoading`))
      }
      if (catalogState.status === `error`) {
        return h(`p`, {
          role: `alert`,
          style: { margin: `10px 0`, fontSize: `12px`, color: `var(--dsw-alias-state-error-primary)` },
        }, t(`catalogUnavailable`))
      }
      if (catalogState.groups.length === 0) {
        return h(`p`, {
          style: { margin: `10px 0`, fontSize: `12px`, color: `var(--dsw-alias-label-tertiary)` },
        }, t(`noTools`))
      }
      return h(`div`, { style: { display: `grid`, gap: `10px`, marginTop: `10px` } },
        catalogState.groups.map(group => h(`fieldset`, {
          key: group.id,
          style: {
            minWidth: 0,
            margin: 0,
            padding: `8px`,
            border: `.5px solid var(--dsw-alias-border-l2)`,
            borderRadius: `var(--dsw-radius-lg)`,
          },
        },
        h(`legend`, {
          style: {
            padding: `0 4px`,
            color: `var(--dsw-alias-label-secondary)`,
            fontSize: `12px`,
          },
        }, group.label),
        group.tools.map(tool => h(ToolOption, {
          key: tool.name,
          tool,
          checked: selected.has(tool.name),
          disabled,
          onChange: checked => onChange(tool.name, checked),
        })))),
      )
    }

    function FreehandCard(props) {
      const form = props.form ?? props.fallbackForm
      const formState = useFormState(form)
      const initial = snapshotOf(formState)
      const [baseline, setBaseline] = useState(initial)
      const [draft, setDraft] = useState(initial)
      const [saving, setSaving] = useState(false)
      const [failed, setFailed] = useState(false)
      const [catalogState, setCatalogState] = useState({ status: `loading`, groups: [] })
      const revision = formState.revision
      const lastRevision = useRef(revision)
      const catalogTools = useMemo(() => groupTools(catalogState), [catalogState])
      const selected = useMemo(
        () => selectedNames(draft.additionalTools, catalogTools),
        [draft.additionalTools, catalogTools],
      )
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
        setDraft(previous => typeof update === `function` ? update(previous) : update)
      }
      const onToolChange = (name, checked) => {
        setDraftValue(previous => {
          const next = selectedNames(previous.additionalTools, catalogTools)
          if (checked) next.add(name)
          else next.delete(name)
          const known = new Set(catalogTools.map(tool => tool.name))
          const unknown = previous.additionalTools.filter(value => value !== LEGACY_MCP_PATTERN && !known.has(value))
          return { ...previous, additionalTools: normalizeNames([...unknown, ...next]) }
        })
      }
      const onSave = async () => {
        if (!form || !dirty || saving || !writable) return
        setSaving(true)
        setFailed(false)
        try {
          const accepted = await form.mutate([
            { op: `set`, path: [`enableSubagents`], value: draft.enableSubagents },
            { op: `set`, path: [`additionalTools`], value: normalizeNames(draft.additionalTools) },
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
            margin: `0`,
            fontSize: `12px`,
            lineHeight: 1.5,
            color: `var(--dsw-alias-label-tertiary)`,
          },
        }, props.t(`additionalToolsHint`)),
        h(ToolCatalog, {
          catalogState,
          selected,
          disabled: !writable || saving,
          onChange: onToolChange,
          t: props.t,
        }),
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
    const inject = [`slots`, `locale`, `configForms`, `remote`]
    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      const settingsForm = ctx.configForms.get(`freehand-settings`)
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), `freehand settings dictionaries`)
      const transport = ctx.plugin(async owner => {
        await owner.remote.$mount(TYPERT_REMOTE)
      })
      const ui = ctx.inject([`slots`, `remote.freehandTools`], scope => {
        const catalog = scope.remote.freehandTools
        scope.slots.inject(`plugins.bundle.config`, () => scope.slots.register({
          name: `plugins.bundle.config`,
          key: BUNDLE_KEY,
          locale: NS,
          inject: () => ({ fallbackForm: settingsForm, catalog }),
        }, FreehandCard))
      })
      ctx.effect(() => async () => {
        await ui.dispose()
        await transport.dispose()
      }, `freehand settings remote and card`)
    }
    exports.NS = NS
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
});
