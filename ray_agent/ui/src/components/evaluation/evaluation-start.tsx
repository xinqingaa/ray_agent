import {useEffect, useMemo, useRef, useState} from 'react'
import {LoadError} from '@/components/settings/form'
import {SettingsRow, SettingsSegment} from '@/components/settings/settings-row'
import {Button} from '@/components/ui/button'
import {Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger} from '@/components/ui/dialog'
import {Input} from '@/components/ui/input'
import {Loader2, Plus} from '@/components/ui/icons'
import {Select} from '@/components/ui/select'
import {Textarea} from '@/components/ui/textarea'
import {configApi} from '@/lib/api/config'
import type {EvaluationBatch, EvaluationCaseId, EvaluationMode, EvaluationOverview, EvaluationStart} from '@/lib/api/evaluation'
import type {ModelCatalog} from '@/lib/api/types'
import {evaluationError, versionLabels} from '@/lib/evaluation-summary'

const repetitions = [{value: '1', label: '1 次'}, {value: '2', label: '2 次'}, {value: '3', label: '3 次'}] as const

export function EvaluationStartDialog({
  overview,
  running,
  dateLabel,
  onStart,
  focusResults,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}: {
  overview: EvaluationOverview
  running: boolean
  dateLabel: (batch: EvaluationBatch) => string
  onStart: (request: EvaluationStart) => Promise<void>
  focusResults: () => void
  open?: boolean
  onOpenChange?: (open: boolean) => void
  hideTrigger?: boolean
}) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = (next: boolean) => {
    if (onOpenChange) onOpenChange(next)
    else setInternalOpen(next)
  }

  const [catalog, setCatalog] = useState<ModelCatalog | null>(null)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [revision, setRevision] = useState(0)
  const [model, setModel] = useState('')
  const [baselineModel, setBaselineModel] = useState('')
  const [judgeModel, setJudgeModel] = useState('')
  const [mode, setMode] = useState<EvaluationMode>('single')
  const [ablationMode, setAblationMode] = useState<'full' | 'preset_body_only'>('full')
  const [referenceId, setReferenceId] = useState('')
  const [baselineTag, setBaselineTag] = useState('')
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [selected, setSelected] = useState<EvaluationCaseId[]>(() => overview.catalog.cases.map(item => item.id))
  const [repeat, setRepeat] = useState<'1' | '2' | '3'>('1')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const lastRequest = useRef<EvaluationStart | null>(null)
  const pending = useRef(false)
  const submitted = useRef(false)
  const repeats = Number(repeat)

  useEffect(() => {
    if (!open) return
    let current = true
    configApi.getModels().then(value => {
      if (!current) return
      const usable = value.models.filter(item => !item.connection_issue)
      setCatalog(value)
      setCatalogError(null)
      setModel(previous => usable.some(entry => entry.id === previous) ? previous
        : usable.find(entry => entry.id === value.default_model)?.id ?? usable[0]?.id ?? '')
      setBaselineModel(previous => usable.some(entry => entry.id === previous) ? previous
        : usable[1]?.id ?? usable[0]?.id ?? '')
    }).catch(reason => {
      if (current) setCatalogError(evaluationError(reason))
    })
    return () => {current = false}
  }, [open, revision])

  const gitTags = useMemo(() => overview.catalog.git_tags ?? [], [overview.catalog.git_tags])
  useEffect(() => {
    if (!baselineTag && gitTags.length > 0) setBaselineTag(gitTags[0])
  }, [baselineTag, gitTags])

  const references = useMemo(() => {
    const selectedSet = new Set(selected)
    const list = overview.batches.filter(item =>
      item.state === 'completed' && item.model === model
      && (item.results ?? []).some(r => r.side === 'candidate' && r.outcome !== 'error' && selectedSet.has(r.case_id))
    )
    return list.sort((a, b) => Number(Boolean(b.pinned_baseline)) - Number(Boolean(a.pinned_baseline)))
  }, [model, overview.batches, selected])

  const reference = references.find(item => item.id === referenceId) ?? references[0]
  const ablatableIds = useMemo(
    () => overview.catalog.cases.filter(c => c.preset_id != null).map(c => c.id),
    [overview.catalog.cases],
  )
  const smokeIds = useMemo(
    () => overview.catalog.cases.filter(c => c.smoke).map(c => c.id),
    [overview.catalog.cases],
  )

  const modeOptions: {value: EvaluationMode; label: string}[] = [
    {value: 'single', label: '仅当前版'},
    {value: 'saved_version', label: '对比历史版本'},
    ...(overview.catalog.dev_git_available && gitTags.length > 0 ? [{value: 'git_tag' as const, label: '重跑 Tag'}] : []),
    {value: 'models', label: '双模型对照'},
    ...(ablatableIds.length > 0 ? [{value: 'preset_ablation' as const, label: '预设消融'}] : []),
    {value: 'bare', label: '裸模型基线'},
  ]

  const invalid = (
    (mode === 'saved_version' && !reference)
    || (mode === 'git_tag' && !baselineTag)
    || (mode === 'models' && !baselineModel)
    || (mode === 'preset_ablation' && ablationMode === 'full' && !selected.some(id => ablatableIds.includes(id)))
    || (mode === 'preset_ablation' && ablationMode === 'preset_body_only' && (!selected.length || selected.some(id => !ablatableIds.includes(id))))
  )

  const multiplier = mode === 'git_tag' || mode === 'models' || mode === 'bare' ? 2
    : mode === 'preset_ablation' ? 2 : 1
  const totalRuns = mode === 'preset_ablation'
    ? selected.filter(id => ablatableIds.includes(id)).length * repeats * 2
      + selected.filter(id => !ablatableIds.includes(id)).length * repeats
    : selected.length * repeats * multiplier

  const usable = catalog?.models.filter(item => !item.connection_issue) ?? []
  const groupedCases = useMemo(() => {
    const groups = (overview.catalog.groups ?? []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    if (!groups.length) return [{id: 'all', title: '全部用例', cases: overview.catalog.cases}]
    return groups.map(g => ({
      id: g.id,
      title: g.title,
      cases: overview.catalog.cases.filter(c => (c.group ?? 'production') === g.id),
    })).filter(g => g.cases.length > 0)
  }, [overview.catalog.cases, overview.catalog.groups])

  function changed() {
    lastRequest.current = null
    setError(null)
  }

  function toggle(id: EvaluationCaseId) {
    setSelected(overview.catalog.cases.map(item => item.id)
      .filter(item => item === id ? !selected.includes(id) : selected.includes(item)))
    changed()
  }

  function applyPresetSelection(ids: EvaluationCaseId[]) {
    setSelected(ids)
    changed()
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (pending.current || !model || !selected.length || invalid || running || catalogError) return
    pending.current = true
    setBusy(true)
    setError(null)
    const request: EvaluationStart = lastRequest.current ?? {
      mode,
      ablation_mode: mode === 'preset_ablation' && ablationMode === 'preset_body_only' ? 'preset_body_only' : undefined,
      model,
      baseline_model: mode === 'models' ? baselineModel : undefined,
      cases: selected,
      repeats,
      compare: false,
      request_id: crypto.randomUUID(),
      reference_id: mode === 'saved_version' ? reference?.id : undefined,
      baseline_tag: mode === 'git_tag' ? baselineTag : undefined,
      judge_model: judgeModel || undefined,
      name: name.trim() || undefined,
      notes: notes.trim() || undefined,
    }
    lastRequest.current = request
    try {
      await onStart(request)
      lastRequest.current = null
      submitted.current = true
      setOpen(false)
    } catch (reason) {
      setError(evaluationError(reason))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  return <Dialog open={open} onOpenChange={next => {if (!pending.current) setOpen(next)}}>
    {!hideTrigger && (
      <DialogTrigger asChild>
        <Button size="sm" disabled={running}><Plus aria-hidden/>新建评测</Button>
      </DialogTrigger>
    )}
    <DialogContent className="flex max-h-[calc(100dvh-3rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[44rem]" showCloseButton={!busy} onInteractOutside={event => event.preventDefault()}
      onCloseAutoFocus={event => {
        if (!submitted.current) return
        submitted.current = false
        event.preventDefault()
        focusResults()
      }}>
      <DialogHeader className="shrink-0 border-b border-border/60 px-5 pt-5 pb-3.5 sm:px-6">
        <DialogTitle>新建评测</DialogTitle>
        <DialogDescription>在隔离临时核心中执行评测；所有结果与交付件仅保存在本机评测目录。</DialogDescription>
      </DialogHeader>
      {/* 弹框是 fixed + inset-0 + h-fit。这里再给表单 flex-1（basis 为 0）和 min-h-0 时，WebKit 会把中间区算成 0，字段被裁掉，底栏画出卡片。 */}
      <form onSubmit={event => void submit(event)} className="flex min-h-0 flex-col overflow-hidden">
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 py-1 sm:px-6">
          {catalogError && <LoadError message={catalogError} onRetry={() => {setCatalogError(null); setRevision(value => value + 1)}}/>}
          {catalog && !usable.length && (
            <p role="status" className="mt-3 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              暂无可用模型，请先在「设置 → 模型提供商」完成配置后再发起评测。
            </p>
          )}
          <div className="divide-y divide-border/70">
            <SettingsRow title="模式" control={
              <SettingsSegment label="评测模式" value={mode} options={modeOptions} disabled={busy}
                onChange={value => {
                  setMode(value)
                  if (value !== 'preset_ablation') setAblationMode('full')
                  if (value === 'preset_ablation' && ablatableIds.length > 0 && !selected.some(id => ablatableIds.includes(id))) {
                    setSelected(ablatableIds)
                  }
                  changed()
                }}/>
            }/>
            {mode === 'preset_ablation' && (
              <SettingsRow
                title="消融粒度"
                description={ablationMode === 'preset_body_only' ? '保持同轮廓、记忆和底座不变，仅遮蔽预设正文；所选用例均须绑定预设。' : '对照无预设自由模式与完整预设包。'}
                control={
                  <SettingsSegment
                    label="消融粒度"
                    value={ablationMode}
                    options={[
                      {value: 'full', label: '自由 vs 预设整包'},
                      {value: 'preset_body_only', label: '仅遮蔽预设正文'},
                    ]}
                    disabled={busy}
                    onChange={value => {
                      setAblationMode(value)
                      if (value === 'preset_body_only' && ablatableIds.length > 0 && selected.some(id => !ablatableIds.includes(id))) {
                        setSelected(ablatableIds)
                      }
                      changed()
                    }}
                  />
                }
              />
            )}
            <SettingsRow title="候选模型" id="evaluation-model" htmlFor="evaluation-model-select" control={
              <Select id="evaluation-model-select" label="候选模型" value={model} disabled={!usable.length || busy} onChange={value => {setModel(value); changed()}}
                displayValue={model || (catalog ? '没有可用模型' : '正在读取模型')}
                options={usable.map(item => ({id: item.id, label: item.id}))} className="mt-0 w-60 sm:w-64"/>
            }/>
            {mode === 'models' && (
              <SettingsRow title="基准模型" id="evaluation-baseline-model" htmlFor="evaluation-baseline-model-select" control={
                <Select id="evaluation-baseline-model-select" label="基准模型" value={baselineModel} disabled={!usable.length || busy}
                  onChange={value => {setBaselineModel(value); changed()}}
                  options={usable.map(item => ({id: item.id, label: item.id}))} className="mt-0 w-60 sm:w-64"/>
              }/>
            )}
            {mode === 'saved_version' && (
              <SettingsRow title="历史基线批次" description={!reference ? '当前模型与所选用例没有可对齐的已完成批次。' : '支持部分用例集与参数差异轻提示。'}
                id="evaluation-reference" htmlFor="evaluation-reference-select" control={
                  reference ? <Select id="evaluation-reference-select" label="历史基线批次" value={reference.id} disabled={busy}
                    options={references.map(item => {
                      const labels = versionLabels(item)
                      const prefix = item.pinned_baseline ? '★ ' : ''
                      return {id: item.id, label: `${prefix}${item.name || labels.candidate} · ${dateLabel(item)}`}
                    })}
                    onChange={value => {setReferenceId(value); changed()}} className="mt-0 w-60 sm:w-72"/> : null
                }/>
            )}
            {mode === 'git_tag' && (
              <SettingsRow title="基准版本 Tag" description="开发态自动按 Tag 检出受管工作树并与当前工作区交错实跑。"
                id="evaluation-baseline-tag" htmlFor="evaluation-baseline-tag-select" control={
                  <Select id="evaluation-baseline-tag-select" label="基准版本 Tag" value={baselineTag} disabled={busy || !gitTags.length}
                    options={gitTags.map(tag => ({id: tag, label: tag}))}
                    onChange={value => {setBaselineTag(value); changed()}} className="mt-0 w-60 sm:w-64"/>
                }/>
            )}
            <SettingsRow title="裁判模型（可选）" description="硬门禁之后异步进行分项打分与换位盲评。" id="evaluation-judge" htmlFor="evaluation-judge-select" control={
              <Select id="evaluation-judge-select" label="裁判模型" value={judgeModel} disabled={busy}
                options={[{id: '', label: '不启用 Judge'}, ...usable.map(item => ({id: item.id, label: item.id}))]}
                onChange={value => {setJudgeModel(value); changed()}} className="mt-0 w-60 sm:w-64"/>
            }/>
            <SettingsRow title="重复次数" control={
              <SettingsSegment label="每个用例运行次数" value={repeat} options={repetitions} disabled={busy} onChange={value => {setRepeat(value); changed()}}/>
            }/>
            <div className="grid gap-3 py-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="eval-start-name" className="text-xs font-medium text-muted-foreground">批次名称（可选）</label>
                <Input id="eval-start-name" maxLength={80} placeholder="例如：v0.0.1 基准" value={name} onChange={e => {setName(e.target.value); changed()}} disabled={busy}/>
              </div>
              <div className="space-y-1">
                <label htmlFor="eval-start-notes" className="text-xs font-medium text-muted-foreground">备注（可选）</label>
                <Textarea id="eval-start-notes" maxLength={500} rows={1} placeholder="记录实验变量" value={notes} onChange={e => {setNotes(e.target.value); changed()}} disabled={busy}/>
              </div>
            </div>
            <fieldset disabled={busy} className="min-w-0 py-3.5">
              <legend className="sr-only">用例</legend>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p aria-hidden className="text-sm font-medium">用例 ({selected.length}/{overview.catalog.cases.length})</p>
                <div className="flex flex-wrap gap-1">
                  {smokeIds.length > 0 && (
                    <Button type="button" size="xs" variant="ghost" onClick={() => applyPresetSelection(smokeIds)}>
                      Smoke ({smokeIds.length} 题)
                    </Button>
                  )}
                  <Button type="button" size="xs" variant="ghost" onClick={() => applyPresetSelection(overview.catalog.cases.map(c => c.id))}>
                    全量 ({overview.catalog.cases.length} 题)
                  </Button>
                  {ablatableIds.length > 0 && (
                    <Button type="button" size="xs" variant="ghost" onClick={() => applyPresetSelection(ablatableIds)}>
                      可消融 ({ablatableIds.length} 题)
                    </Button>
                  )}
                </div>
              </div>
              <div className="space-y-3">
                {groupedCases.map(group => (
                  <div key={group.id}>
                    <p className="mb-1 px-2 text-xs font-medium text-muted-foreground">{group.title}</p>
                    <div className="space-y-0.5">
                      {group.cases.map(item => (
                        <label key={item.id} className="flex items-start gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/55">
                          <input type="checkbox" checked={selected.includes(item.id)} onChange={() => toggle(item.id)} className="mt-0.5 shrink-0 accent-signal"/>
                          <span className="min-w-0">
                            <span className="flex items-center gap-1.5">
                              <span>{item.title}</span>
                              {item.smoke && <span className="rounded bg-signal-soft px-1 py-0.5 text-[10px] font-medium text-signal">Smoke</span>}
                              {item.preset_id && <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">{item.preset_id}</span>}
                            </span>
                            <span className="block text-meta text-muted-foreground">{item.criteria}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
          </div>
          {error && <p role="alert" className="mb-3 text-sm text-state-failed">{error}</p>}
        </div>
        <DialogFooter className="shrink-0 items-center border-t border-border/70 px-5 py-3 sm:px-6 sm:justify-between">
          <p role="status" className="text-meta tabular-nums text-muted-foreground">{selected.length} 项用例 · 预计新运行 {totalRuns} 次</p>
          <div className="flex items-center justify-end gap-2">
            <DialogClose asChild><Button size="sm" variant="ghost" disabled={busy}>取消</Button></DialogClose>
            <Button size="sm" type="submit" disabled={busy || running || !model || !selected.length || invalid || !!catalogError}>
              {busy && <Loader2 className="motion-safe:animate-spin" aria-hidden/>}开始评测
            </Button>
          </div>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
