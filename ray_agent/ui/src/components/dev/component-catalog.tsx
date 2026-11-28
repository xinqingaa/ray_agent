import {useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {toast} from 'sonner'
import {ThemeToggle} from '@/components/theme-toggle'
import {StartupScreen} from '@/components/core-gate'
import {SessionItem} from '@/components/session-item'
import {cn} from '@/lib/utils'
import type {ApprovalStatus, RunView, TimelineItem} from '@/lib/session-view'
import {FixtureClock} from '@/components/run/clock'
import {RunStatusBar} from '@/components/run/status-bar'
import {PlanBar} from '@/components/run/plan-bar'
import {PlanListDialog} from '@/components/run/plan-list-dialog'
import {ToolCard} from '@/components/run/tool-card'
import {ToolGroup} from '@/components/run/tool-group'
import {FinalReply, NarrationBlock, UserMessage} from '@/components/run/messages'
import {ReasoningDisclosure} from '@/components/run/reasoning-disclosure'
import {isPresetStarterPrompt, PresetCapsule, PresetPicker, PresetStarters} from '@/components/preset-picker'
import type {PresetItem} from '@/lib/api/skills'
import {AskCard} from '@/components/run/ask-card'
import {ApprovalCard} from '@/components/run/approval-card'
import {DeliveryCard} from '@/components/run/delivery-card'
import {AttemptNotice, CompactionNotice} from '@/components/run/notices'
import {RunStatus} from '@/components/run/run-status'
import {RunEndBar} from '@/components/run/run-end-bar'
import {PlusCommandMenu, SlashCommandList} from '@/components/input-command-menu'
import {ContextRing} from '@/components/run/context-ring'
import type {CommandContext} from '@/lib/commands'
import {Timeline} from '@/components/run/timeline-item'
import {ModelPicker} from '@/components/model-picker'
import {MarkdownContent} from '@/components/markdown-content'
import {previewBodyKind} from '@/components/run/file-icon'
import type {ModelCatalog} from '@/lib/api/types'
import {McpServerRow} from '@/components/settings/mcp-section'
import {A2aServerRow} from '@/components/settings/a2a-section'
import {AppearanceSection} from '@/components/settings/appearance-section'
import {GeneralSection} from '@/components/settings/general-section'
import {ModelConnections} from '@/components/settings/model-connections'
import {ToolPolicySection, type ToolPolicyForm} from '@/components/settings/tool-policy-section'
import {VoiceSettingRow} from '@/components/settings/voice-settings'
import {VoiceModelStatus} from '@/components/voice-model-status'
import {VoiceToolbar, type VoicePhase} from '@/components/voice-toolbar'
import {TaskInspector, TaskInspectorTabs, useTaskInspector} from '@/components/task-layout'
import {Button} from '@/components/ui/button'
import {Collapsible, CollapsibleContent, CollapsibleTrigger, collapsibleChevron, collapsibleSideChevron} from '@/components/ui/collapsible'
import {ChevronDown, ChevronRight, Folder, HeartHandshake, Presentation, Table} from '@/components/ui/icons'
import {Input} from '@/components/ui/input'
import {FolderToolbarActions} from '@/components/workspace/folder-toolbar-actions'
import {FolderTree} from '@/components/workspace/folder-tree'
import {WorkspaceRowActions} from '@/components/workspace/workspace-row-menu'
import {WorkspaceStatus} from '@/components/workspace/workspace-status'
import {menuFolderTree, menuWorkspace} from '@/fixtures/context-menus'
import {createGeneralSettingsFixture} from '@/fixtures/general-settings'
import {createProviderSettingsFixture} from '@/fixtures/provider-settings'
import {voiceLevelsFixture, voiceModelFixture} from '@/fixtures/voice-settings'
import {
  approvalCall,
  approvalMcpCall,
  askStates,
  deliveryStates,
  messageStates,
  PLAN_CHANGED_NOW,
  PLAN_TOOL_RUNNING_NOW,
  PLAN_WALKTHROUGH_NOW,
  planStates,
  planRevisionState,
  planToolRunning,
  planWalkthrough,
  runStates,
  sessionItemStates,
  settingsListStates,
  toolGroups,
  toolStates,
  usageStates,
} from '@/fixtures/states'

type Source = '真实' | '合成'

const SECTIONS = [
  ['status-bar', '运行状态条'],
  ['plan-bar', '计划条'],
  ['tool-card', '工具卡'],
  ['tool-group', '工具组'],
  ['replies', '旁白与最终回复'],
  ['process-block', '过程块'],
  ['model-picker', '模型菜单'],
  ['file-preview', '文件预览'],
  ['user-message', '用户消息'],
  ['ask-card', '提问卡'],
  ['approval-card', '审批卡'],
  ['delivery-card', '交付卡'],
  ['compaction', '压缩提示'],
  ['attempt', '失败尝试提示'],
  ['run-end', '终态条'],
  ['context-ring', '上下文环'],
  ['input-commands', '输入命令'],
  ['voice-toolbar', '语音输入工具栏'],
  ['session-item', '会话列表项'],
  ['context-menus', '右键菜单与文件夹工具栏'],
  ['settings-list', '设置列表项'],
  ['settings-general-preview', '通用设置'],
  ['settings-voice-preview', '语音设置'],
  ['settings-appearance', '外观设置'],
  ['settings-providers', '模型提供商'],
  ['collapsible', '折叠组件'],
  ['composed', '组合：真实会话'],
] as const

function State({label, source, children, className}: {label: string; source: Source; children: ReactNode; className?: string}) {
  return (
    <figure className={cn('min-w-0', className)}>
      <figcaption className="mb-1.5 flex items-center gap-2 text-xs">
        <span className="font-medium">{label}</span>
        <span className={cn('rounded-sm px-1.5 leading-5', source === '真实' ? 'bg-state-success-soft text-state-success' : 'bg-muted text-muted-foreground')}>
          {source}
        </span>
      </figcaption>
      {children}
    </figure>
  )
}

function Section({id, title, note, columns = 1, children}: {id: string; title: string; note?: string; columns?: 1 | 2 | 3; children: ReactNode}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24 border-t pt-6">
      <h2 id={`${id}-title`} className="text-base font-semibold">{title}</h2>
      {note && <p className="mt-1 max-w-3xl text-meta text-muted-foreground">{note}</p>}
      <div
        className={cn(
          'mt-4 grid gap-x-6 gap-y-5',
          columns === 2 && 'lg:grid-cols-2',
          columns === 3 && 'md:grid-cols-2 xl:grid-cols-3',
        )}
      >
        {children}
      </div>
    </section>
  )
}

function Surface({children, className}: {children: ReactNode; className?: string}) {
  return <div className={cn('rounded-lg border bg-card p-3', className)}>{children}</div>
}

function GeneralSettingsFixture() {
  const [{agent, host}] = useState(createGeneralSettingsFixture)
  const [reload, setReload] = useState(0)
  const [voice, setVoice] = useState<'off' | 'local' | 'deepseek'>('off')
  return <>
    <Button type="button" size="xs" variant="outline" className="mb-2" onClick={() => setReload(count => count + 1)}>重新读取偏好</Button>
    <Surface className="@container/form [scrollbar-gutter:stable] overflow-y-auto">
      <GeneralSection key={reload} agent={agent} host={host} hasUnsavedChanges
        voice={<VoiceSettingRow voice={voice} remote={{phase: 'ready'}}
          localModel={<VoiceModelStatus model={voiceModelFixture('available')}/>} onChange={setVoice}/>}/>
    </Surface>
  </>
}

function VoiceSettingsFixture() {
  const [voice, setVoice] = useState<'off' | 'local' | 'deepseek'>('deepseek')
  return <Surface className="@container/form">
    <VoiceSettingRow voice={voice} remote={{phase: 'unconfigured'}} onChange={setVoice} onConfigure={noop}
      localModel={<VoiceModelStatus model={voiceModelFixture('not_installed')}/>}/>
  </Surface>
}

const VOICE_TOOLBAR_STATES: {label: string; phase: VoicePhase; seconds?: number; error?: string}[] = [
  {label: '仅远程可用', phase: 'confirm'},
  {label: '等待准备资源', phase: 'setup'},
  {label: '录音中', phase: 'recording', seconds: 26},
  {label: '最后十秒', phase: 'recording', seconds: 110},
  {label: '正在转写', phase: 'transcribing'},
  {label: '转写失败', phase: 'error', error: '转写连接超时，可以重试。'},
]

function AppearanceFixture() {
  const inspector = useTaskInspector(true, true)
  return <>
    <Surface className="@container/form"><AppearanceSection/></Surface>
    <div className="relative mt-2 flex min-h-20 items-stretch justify-end rounded-lg border bg-background">
      <TaskInspector state={inspector} label="工作台宽度预览">
        <p className="px-4 py-3 text-meta text-muted-foreground">工作台宽度预览</p>
      </TaskInspector>
    </div>
  </>
}

function FolderToolsFixture() {
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null)
  return <Surface className="p-0">
    <TaskInspectorTabs workspace value="folder" onChange={noop} onActions={setToolbar} onClose={noop}/>
    {toolbar && createPortal(<FolderToolbarActions directory="资料" revealLabel="在 Finder 中显示" collapsible onAdd={noop} onNewFolder={noop} onReveal={noop}/>, toolbar)}
    <div className="border-t p-2">
      <FolderTree tree={menuFolderTree} selectedPath="资料" onSelect={noop} onToggle={noop} onRetry={noop} onReveal={noop} onAdd={noop}/>
    </div>
  </Surface>
}

const ignoreProviderDirty = () => {}

function CollapsibleFixture() {
  const [controlled, setControlled] = useState(false)
  return <>
    <Surface className="p-0">
      <Collapsible>
        <CollapsibleTrigger className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
          <span className="min-w-0 flex-1">非受控，默认收起</span>
          <ChevronRight className={cn('size-3.5 shrink-0 text-faint', collapsibleSideChevron)} aria-hidden/>
        </CollapsibleTrigger>
        <CollapsibleContent className="px-3 pb-3 text-meta text-muted-foreground">
          <p>收起时内容保持挂载但隐藏且不可聚焦；展开时行高从零过渡到自适应。</p>
        </CollapsibleContent>
      </Collapsible>
    </Surface>
    <Surface className="p-0">
      <Collapsible open={controlled} onOpenChange={setControlled}>
        <div className="flex items-center gap-2 px-3 py-2">
          <span className="min-w-0 flex-1 text-sm">受控，触发器为图标按钮</span>
          <CollapsibleTrigger asChild>
            <Button type="button" size="icon-sm" variant="ghost" aria-label={controlled ? '收起示例' : '展开示例'}>
              <ChevronDown className={collapsibleChevron} aria-hidden/>
            </Button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="px-3 pb-3 text-meta text-muted-foreground">
          <p>展开箭头转 180 度，与内容共用动效 token；减少动态效果时直接切换。</p>
        </CollapsibleContent>
      </Collapsible>
    </Surface>
  </>
}

const PRESET_SHOWCASE_FIXTURES: PresetItem[] = [
  {
    id: 'preset-ppt',
    title: '制作 PPT',
    subtitle: '对齐结构，生成可预览可导出演示稿',
    placeholder: '说明主题、受众和大致页数，也可直接拖入参考文档',
    icon: 'presentation',
    execution_profile: 'workspace_task',
    default_participate_in_memory: true,
    depends_on: [],
    starters: [
      {label: '工作汇报演示稿', prompt: '帮我做一份工作汇报演示稿：先整理核心结论和几页结构，再做成可直接预览的演示页面。'},
      {label: '方案提案 / 路演', prompt: '帮我做一份方案提案演示稿：突出背景痛点、核心方案、收益对比与落地计划。'},
    ],
  },
  {
    id: 'preset-excel',
    title: '清洗 Excel',
    subtitle: '多表整合、口径清洗与公式核算',
    placeholder: '拖入表格并说明合并、清洗或汇总要求',
    icon: 'table',
    execution_profile: 'workspace_task',
    default_participate_in_memory: true,
    depends_on: [],
    starters: [
      {label: '合并多张表格', prompt: '请先盘点我提供的几张表格结构与字段差异，给出合并口径后再生成整合后的工作簿。'},
      {label: '清洗去重与校验', prompt: '帮我清洗表格里的重复行、格式混乱和异常值，列出问题清单并输出干净表格。'},
    ],
  },
  {
    id: 'preset-web-tool',
    title: '互动网页',
    subtitle: '快速做成可交互、可直接打开的小工具',
    placeholder: '描述想要的小工具功能、输入输出或数据保存方式',
    icon: 'globe',
    execution_profile: 'workspace_task',
    default_participate_in_memory: true,
    depends_on: [],
    starters: [
      {label: '做一个实用小工具', prompt: '帮我做一个可直接在应用内打开使用的单页小工具，界面干净好用，交互直接。'},
    ],
  },
  {
    id: 'preset-doc-brief',
    title: '文档提炼',
    subtitle: '通读多份材料，输出一页结论与拆解',
    placeholder: '拖入文档、会议记录或粘贴内容，说明想给谁看',
    icon: 'file-text',
    execution_profile: 'interactive',
    default_participate_in_memory: true,
    depends_on: [],
    starters: [
      {label: '一页决策速览', prompt: '请通读我提供的材料，按「核心结论 / 关键依据 / 风险与待确认」提炼成一页速览。'},
    ],
  },
  {
    id: 'preset-interview',
    title: '面试准备',
    subtitle: '模拟追问、打磨简历或摸底岗位行情',
    placeholder: '贴入目标岗位 / 拖入简历，或直接点下方选定准备模式',
    icon: 'briefcase',
    execution_profile: 'interactive',
    default_participate_in_memory: true,
    depends_on: [],
    starters: [
      {label: '模拟面试官追问', prompt: '请进入【模拟面试官】模式：你一次只问一个问题，根据我的回答做真实深挖追问，最后再统一复盘点评。'},
    ],
  },
  {
    id: 'preset-emotional-support',
    title: '情绪疏导',
    subtitle: '先接住情绪与压力，平稳后再理清头绪',
    placeholder: '说说现在让你觉得累、烦躁或自责的事，哪怕只有几句也可以',
    icon: 'heart-handshake',
    execution_profile: 'dialogue',
    default_participate_in_memory: false,
    depends_on: [],
    starters: [
      {label: '先倾诉一下，不用急着给建议', prompt: '我现在有点难受和疲惫，想先跟你说说心里话，请先陪我聊聊、帮我稳一稳，不用急着给我列行动清单。'},
      {label: '帮我把烦心事理一理', prompt: '我现在情绪还算稳定，想请你帮我把眼下这件烦心事拆开看看：哪些已经可控、哪些先放一放，接下来迈出最小的一步。'},
    ],
  },
]

function PresetShowcaseFixture() {
  const [selectedId, setSelectedId] = useState<string | null>('preset-emotional-support')
  const [draftText, setDraftText] = useState('')
  const selected = PRESET_SHOWCASE_FIXTURES.find(item => item.id === selectedId) ?? null
  const handleSelect = (nextId: string | null) => {
    if (nextId !== selectedId && isPresetStarterPrompt(draftText, PRESET_SHOWCASE_FIXTURES)) {
      setDraftText('')
    }
    setSelectedId(nextId)
  }
  return <Surface className="space-y-3">
    <div data-preset-preview-box className="rounded-2xl border bg-background p-3 shadow-(--paper-shadow)">
      {selected && <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <PresetCapsule preset={{id: selected.id, title: selected.title, icon: selected.icon, active: true}} onClear={() => handleSelect(null)}/>
      </div>}
      <p data-preset-preview-text className="min-h-6 text-sm text-foreground">
        {draftText || <span className="text-muted-foreground">{selected?.placeholder ?? '描述目标，或拖入材料'}</span>}
      </p>
    </div>
    {selected && (
      <PresetStarters
        preset={selected}
        activePrompt={draftText}
        onPick={prompt => setDraftText(current => current.trim() === prompt.trim() ? '' : prompt)}
      />
    )}
    <PresetPicker
      presets={PRESET_SHOWCASE_FIXTURES}
      selectedId={selected?.id ?? null}
      onSelect={handleSelect}
    />
  </Surface>
}

function ProviderSettingsFixture() {
  const [{initial, api}] = useState(createProviderSettingsFixture)
  const [source, setSource] = useState(initial)
  const [editing, setEditing] = useState(false)
  return <Surface className={cn('@container/form', editing && 'h-[min(40rem,75dvh)]')}>
    <ModelConnections initial={source} api={api} onChange={setSource} onEditingChange={setEditing} onDirtyChange={ignoreProviderDirty}/>
  </Surface>
}

function InteractiveApproval() {
  const [status, setStatus] = useState<ApprovalStatus>('pending')
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null)
  const decide = (decision: 'approve' | 'reject') => {
    setSubmitting(decision)
    setTimeout(() => {
      setSubmitting(null)
      setStatus(decision === 'approve' ? 'approved' : 'rejected')
    }, 900)
  }
  return (
    <div className="space-y-2">
      <ApprovalCard
        call={approvalCall}
        status={status}
        decidedAt={status === 'pending' ? null : PLAN_TOOL_RUNNING_NOW + 5000}
        submitting={submitting}
        onApprove={() => decide('approve')}
        onReject={() => decide('reject')}
      />
      {status !== 'pending' && (
        <button type="button" className="text-xs text-signal hover:underline" onClick={() => setStatus('pending')}>
          恢复为待审批
        </button>
      )}
    </div>
  )
}

function ComposedSession({items, runs, plan, usage}: {items: TimelineItem[]; runs: RunView[]; plan: ReactNode; usage: ReactNode}) {
  const [selected, setSelected] = useState<string | null>(null)
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border bg-background">
      <div className="max-h-[560px] overflow-y-auto px-4 py-4">
        <Timeline items={items} runs={runs} handlers={{selectedCallId: selected, onOpenCall: setSelected}}/>
      </div>
      <div className="space-y-2 border-t bg-card/60 p-3">
        {plan}
        <div className="flex items-center justify-between rounded-lg border bg-card px-3 py-2 text-meta text-faint">
          <span>输入框（阶段二接入）</span>
          {usage}
        </div>
      </div>
    </div>
  )
}

const noop = () => toast.info('目录页中的操作不会调用接口')

function pickerModel(id: string, family: string, choices: {id: string; enabled: boolean}[], defaultChoice: string, vision = false): ModelCatalog['models'][number] {
  return {
    id, vendor: family === 'gpt-6' ? 'openai' : 'deepseek', vendor_label: family === 'gpt-6' ? 'OpenAI' : 'DeepSeek',
    vision, context_window: family === 'gpt-6' ? 272_000 : 1_000_000, max_output: family === 'gpt-6' ? 128_000 : 393_216,
    choices: choices.map(choice => choice.id), default_choice: defaultChoice, reasoning_options: choices,
    reasoning_ordered: true, reasoning_family: family, temperature_when: family === 'gpt-6' ? 'always' : 'disabled', temperature_max: 2,
  }
}

const deepseekChoices = [
  {id: 'disabled', enabled: false},
  {id: 'low', enabled: true},
  {id: 'high', enabled: true},
  {id: 'max', enabled: true},
]
const gptOpened = ['low', 'medium', 'high', 'xhigh', 'max'].map(id => ({id, enabled: true}))

const pickerCatalog: ModelCatalog = {
  provider: 'fixture',
  default_model: 'deepseek-v4-pro',
  models: [
    pickerModel('deepseek-flash', 'deepseek-v4', deepseekChoices, 'high', true),
    pickerModel('deepseek-v4-pro', 'deepseek-v4', deepseekChoices, 'high'),
    pickerModel('gpt-6.2-sol', 'gpt-6', gptOpened, 'medium', true),
    pickerModel('gpt-6.2-astra', 'gpt-6', gptOpened, 'medium', true),
    pickerModel('gpt-6.1-sol', 'gpt-6', gptOpened, 'medium', true),
    pickerModel('gpt-6-luna', 'gpt-6', [{id: 'none', enabled: false}, ...gptOpened], 'medium', true),
    pickerModel('gpt-6-astra', 'gpt-6', gptOpened, 'medium', true),
  ],
}

function processFixture(settled: boolean): TimelineItem[] {
  const items: TimelineItem[] = [
    {id: 'proc-n', kind: 'narration', runId: 'run-catalog', at: 1, text: '先查看上传的清单。', turnIndex: 1},
    {id: 'proc-t', kind: 'tools', runId: 'run-catalog', at: 2, turnIndex: 1, calls: toolGroups.allSucceeded},
  ]
  return settled ? [...items, {id: 'proc-f', kind: 'final', runId: 'run-catalog', at: 3, text: '清单已整理完成。', summary: null}] : items
}

function PreviewSample({name, text}: {name: string; text: string}) {
  return previewBodyKind(name) === 'markdown'
    ? <MarkdownContent content={text}/>
    : <pre className="whitespace-pre-wrap font-mono text-xs">{text}</pre>
}

const commandIdle: CommandContext = {
  hasSession: true,
  hasRuns: true,
  runStatus: 'idle',
  waitingApproval: false,
  waitingReply: false,
  submitting: false,
  uploading: false,
  compacting: false,
  planMode: false,
  actions: {openFilePicker: noop, togglePlan: noop, compact: noop},
}

const commandRunning: CommandContext = {
  ...commandIdle,
  runStatus: 'running',
}

const commandNoRuns: CommandContext = {
  ...commandIdle,
  hasRuns: false,
}

const toolPolicyFixture: ToolPolicyForm = {
  load: {phase: 'ready'},
  config: {
    rules: {'mcp:*': 'ask', 'a2a:*': 'ask', 'mcp:qiniu:*': 'allow', shell_execute: 'ask'},
    default_rules: {'mcp:*': 'ask', 'a2a:*': 'ask'},
    fallback: 'allow',
    builtin_toolsets: [
      {toolset: 'file', functions: ['read_file', 'read_document', 'write_file', 'replace_in_file', 'search_in_file', 'find_files']},
      {toolset: 'shell', functions: ['shell_execute', 'shell_read_output', 'shell_wait_process', 'shell_write_input', 'shell_kill_process']},
      {toolset: 'browser', functions: ['browser_view', 'browser_navigate']},
      {toolset: 'search', functions: ['search_web']},
      {toolset: 'deliver', functions: ['deliver_files']},
    ],
  },
  mcpServers: settingsListStates.mcp,
  a2aServers: settingsListStates.a2a,
  rules: {'mcp:*': 'ask', 'a2a:*': 'ask', 'mcp:qiniu:*': 'allow', shell_execute: 'ask'},
  dirty: false,
  saving: false,
  savedAt: null,
  saveError: null,
  setRule: noop,
  restoreDefaults: noop,
  reset: noop,
  save: async () => {
    noop()
  },
  reload: noop,
}

export function ComponentCatalog() {
  return (
    <div className="min-h-full bg-background">
      <header className="sticky top-0 z-20 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-3">
          <h1 className="text-lg font-semibold">组件状态目录</h1>
          <span className="text-xs text-muted-foreground">仅开发模式</span>
          <div className="ml-auto"><ThemeToggle className="size-8"/></div>
        </div>
        <nav aria-label="组件" className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-6 pb-2 scrollbar-hide">
          {SECTIONS.map(([id, title]) => (
            <a
              key={id}
              href={`#${id}`}
              className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {title}
            </a>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-6 pt-4 pb-24">
        <p className="max-w-3xl text-meta text-muted-foreground">
          逐个组件列出界面与交互子计划要求的全部状态，作为修改组件时的回归入口。标“真实”的状态来自 W1 评测与走查会话的真实事件，
          标“合成”的是这些事件里不会出现的状态，按视图模型契约改写。运行中的计时从夹具记录的时刻开始走秒。
        </p>

        <Section id="status-bar" title="运行统计" note="生成时跟随当前过程，完成后附在回复下方；停止和失败附在结束记录下方。结束后补上本次运行 Token，所有模式一致。">
          <State label="空闲（不占位）" source="真实"><RunStatusBar run={runStates.idle}/></State>
          <State label="正在思考" source="真实"><FixtureClock at={runStates.modelNow}><div className="flex flex-wrap items-center gap-x-3"><div className="min-w-0 flex-1"><RunStatus place="timeline" compacting={false} pendingSend={false} activity="model" since={runStates.modelNow - 6000} streaming={false} running/></div><RunStatusBar run={runStates.model} className="ml-auto"/></div></FixtureClock></State>
          <State label="工具执行中（动词在工具行）" source="真实"><FixtureClock at={runStates.toolNow}><RunStatusBar run={runStates.tool}/></FixtureClock></State>
          <State label="计划模式" source="合成"><FixtureClock at={runStates.toolNow}><RunStatusBar run={runStates.planMode}/></FixtureClock></State>
          <State label="等你回复（句子在提问卡）" source="真实"><FixtureClock at={runStates.waitingReplyNow}><RunStatusBar run={runStates.waitingReply}/></FixtureClock></State>
          <State label="等你批准（句子在审批卡）" source="合成"><FixtureClock at={runStates.toolNow}><RunStatusBar run={runStates.waitingApproval}/></FixtureClock></State>
          <State label="正在停止" source="合成"><FixtureClock at={runStates.toolNow}><div className="flex flex-wrap items-center gap-x-3"><div className="min-w-0 flex-1"><RunStatus place="timeline" compacting={false} pendingSend={false} activity="stopping" since={runStates.toolNow - 2000} streaming={false} running={false}/></div><RunStatusBar run={runStates.stopping} className="ml-auto"/></div></FixtureClock></State>
          <State label="正在准备执行环境" source="合成"><Surface><RunStatus place="timeline" compacting={false} pendingSend={false} activity="preparing_environment" streaming={false} running={false}/></Surface></State>
          <State label="已完成（保留统计）" source="合成"><RunStatusBar showCost sessionCost={{usd: 452_000}} onOpenDetails={noop}
            run={{...runStates.tool, costNanos: 322_000, status: 'completed', endedAt: runStates.toolNow, summary: messageStates.finalShort.summary}}/></State>
          <State label="失败（原因在时间线）" source="合成"><Surface className="text-meta text-faint"><RunStatus place="headline" status="failed" compacting={false}/>原因和重试只在时间线终态条。</Surface></State>
          <State label="已停止（记录在时间线）" source="合成"><Surface className="flex items-center gap-2 text-sm"><span className="font-medium">会话标题</span><RunStatus place="headline" status="cancelled" compacting={false}/><span className="text-meta text-faint">停止记录留在时间线。</span></Surface></State>
          <State label="已中断（原因在时间线）" source="合成"><Surface className="text-meta text-faint"><RunStatus place="headline" status="interrupted" compacting={false}/>原因只在时间线终态条。</Surface></State>
        </Section>

        <Section id="plan-bar" title="计划条" columns={2} note="只在本次运行已写出自己的计划时出现，或计划模式结束后等待确认执行；其余时候完全不占位。收起时显示整体进度及当前阶段和子步骤；点击浮动弹层，只显示最新清单的分层任务与状态，不重复计数。">
          <State label="无计划（不占位）" source="真实">
            <Surface className="text-meta text-faint">
              <PlanBar plan={planStates.none} runStatus="running"/>
              短任务、新运行尚未写计划、运行结束后，计划条都不渲染。
            </Surface>
          </State>
          <State label="计划模式结束（待确认执行）" source="合成">
            <PlanBar plan={planStates.inProgress} proposal execute={{onClick: noop}}/>
          </State>
          <State label="进行中（折叠）" source="真实">
            <FixtureClock at={planStates.inProgressNow}><PlanBar plan={planStates.inProgress} runStatus="running"/></FixtureClock>
          </State>
          <State label="进行中（点击打开弹层）" source="真实">
            <FixtureClock at={planStates.inProgressNow}><PlanBar plan={planStates.inProgress} runStatus="running"/></FixtureClock>
          </State>
          <State label="全部完成（运行尚未结束）" source="真实">
            <PlanBar plan={planStates.allDone} runStatus="running"/>
          </State>
          <State label="计划被修改（状态变化）" source="真实">
            <FixtureClock at={PLAN_CHANGED_NOW}><PlanBar plan={planStates.changed} runStatus="running"/></FixtureClock>
          </State>
          <State label="计划调整后只显示最新清单" source="合成">
            <PlanBar plan={planRevisionState} runStatus="running"/>
          </State>
          <State label="本阶段已完成，仍有后续阶段" source="合成">
            <PlanBar plan={planStates.staged} runStatus="completed" defaultOpen/>
          </State>
          <State label="计划被修改（新增与删除）" source="合成">
            <FixtureClock at={planStates.inProgressNow + 1500}><PlanBar plan={planStates.rewritten} runStatus="running"/></FixtureClock>
          </State>
        </Section>

        <Section id="tool-card" title="工具卡" columns={2} note="按工具族显示图标，动词标题与关键参数在一行内，状态、耗时与结果摘要右对齐。点击行展开参数与结果原文，并在工作台打开该调用。">
          <State label="运行中" source="真实"><Surface><FixtureClock at={PLAN_TOOL_RUNNING_NOW}><ToolCard call={toolStates.running} onOpen={noop}/></FixtureClock></Surface></State>
          <State label="成功" source="真实"><Surface><ToolCard call={toolStates.succeeded} onOpen={noop}/><ToolCard call={toolStates.succeededShell} onOpen={noop}/></Surface></State>
          <State label="未成功" source="合成"><Surface><ToolCard call={toolStates.failed} onOpen={noop}/></Surface></State>
          <State label="被拒绝" source="合成"><Surface><ToolCard call={toolStates.denied} onOpen={noop}/></Surface></State>
          <State label="未执行" source="合成"><Surface><ToolCard call={toolStates.skipped} onOpen={noop}/></Surface></State>
          <State label="已取消" source="合成"><Surface><ToolCard call={toolStates.cancelled} onOpen={noop}/></Surface></State>
          <State label="结果被截断（展开）" source="合成"><Surface><ToolCard call={toolStates.truncated} onOpen={noop} defaultExpanded/></Surface></State>
          <State label="参数过长（展开）" source="合成"><Surface><ToolCard call={toolStates.longArgs} onOpen={noop} defaultExpanded/></Surface></State>
          <State label="选中（在工作台显示中）" source="真实"><Surface><ToolCard call={toolStates.succeeded} selected onOpen={noop}/></Surface></State>
        </Section>

        <Section id="tool-group" title="工具组" columns={3} note="一轮多个调用时整体显示为一组，标题给出数量与整体状态；一轮只有一个调用时直接显示工具卡。">
          <State label="部分完成" source="合成"><Surface><FixtureClock at={PLAN_TOOL_RUNNING_NOW}><ToolGroup calls={toolGroups.partial}/></FixtureClock></Surface></State>
          <State label="全部成功" source="真实"><Surface><ToolGroup calls={toolGroups.allSucceeded}/></Surface></State>
          <State label="含未成功" source="合成"><Surface><ToolGroup calls={toolGroups.withFailure}/></Surface></State>
        </Section>

        <Section id="replies" title="旁白、思考过程与最终回复" columns={2} note="旁白比最终回复弱一级；思考过程默认收起，首段无标题时维持正文排版。">
          <State label="旁白" source="真实"><Surface><NarrationBlock text={messageStates.narration}/></Surface></State>
          <State label="旁白（W6 增量渲染入口）" source="合成"><Surface><NarrationBlock text={messageStates.narration.slice(0, 18)} streaming/></Surface></State>
          <State label="思考过程（可展开）" source="合成">
            <Surface>
              <ReasoningDisclosure
                content={'1. 先接住用户自我苛责带来的疲惫感，不做说教。\n2. 区分“对自己高标准”与“全天候自我审判”。\n3. 给出一个不制造新压力的小步练习。'}
                reasoningTokens={459}
                modelMs={8139}
              />
            </Surface>
          </State>
          <State label="无摘要思考计数提示" source="合成">
            <Surface><ReasoningDisclosure content={null} reasoningTokens={256} modelMs={14200}/></Surface>
          </State>
          <State label="短文本（首段普通正文）" source="真实"><Surface><FinalReply text={'对自己要求很高，已经够费力了。一直紧绷着反复挑刺，连休息都像欠了债一样。\n\n如果你现在很累，先允许自己停下来喘口气。'} summary={messageStates.finalShort.summary}/></Surface></State>
          <State label="表格" source="真实"><Surface><FinalReply text={messageStates.finalTable.text} summary={messageStates.finalTable.summary}/></Surface></State>
          <State label="排版全集" source="合成" className="lg:col-span-2"><Surface><FinalReply text={messageStates.typography}/></Surface></State>
          <State label="长文本与代码块" source="合成" className="lg:col-span-2"><Surface><FinalReply text={messageStates.finalLong.text} summary={messageStates.finalLong.summary}/></Surface></State>
        </Section>

        <Section id="process-block" title="过程块" columns={2} note="同一轮的旁白和工具组收成一块。运行中展开；出现最终回复后收成一行，点击再展开。">
          <State label="运行中" source="合成"><Surface><Timeline items={processFixture(false)}/></Surface></State>
          <State label="已收起" source="合成"><Surface><Timeline items={processFixture(true)}/></Surface></State>
        </Section>

        <Section id="model-picker" title="模型菜单" columns={2} note="全部模型按厂商分组同列，思考区位置固定，换模型不改变菜单高度。不能关闭思考的模型开关置灰。目录读取失败时触发器仍在。">
          <State label="有序档位" source="合成"><Surface><ModelPicker catalog={pickerCatalog} savedModel="deepseek-v4-pro" savedReasoning="high" onSelection={noop}/></Surface></State>
          <State label="目录读取失败" source="合成"><Surface><ModelPicker loadError="模型能力读取失败" onSelection={noop}/></Surface></State>
        </Section>

        <Section id="file-preview" title="文件预览" columns={2} note="Markdown 使用与回复相同的渲染器。纯文本仍按原文显示。">
          <State label="Markdown" source="合成"><Surface><PreviewSample name="notes.md" text={messageStates.finalLong.text}/></Surface></State>
          <State label="Markdown 扩展名" source="合成"><Surface><PreviewSample name="guide.mdx" text={'# 标题\n\n一段说明。'}/></Surface></State>
          <State label="纯文本" source="合成"><Surface><PreviewSample name="output.txt" text={'第一行\n第二行'}/></Surface></State>
        </Section>

        <Section id="user-message" title="用户消息" columns={3}>
          <State label="普通（悬浮显示时间与复制）" source="真实"><Surface><UserMessage text={messageStates.user.text} at={PLAN_TOOL_RUNNING_NOW}/></Surface></State>
          <State label="带附件" source="真实"><Surface><UserMessage text={messageStates.userWithAttachment.text} at={PLAN_TOOL_RUNNING_NOW - 3_600_000} attachments={messageStates.userWithAttachment.attachments}/></Surface></State>
          <State label="补充要求" source="合成"><Surface><UserMessage text={messageStates.userInjected.text} at={PLAN_TOOL_RUNNING_NOW} injected/></Surface></State>
        </Section>

        <Section id="ask-card" title="提问卡" columns={2} note="等你回复时，输入框提示“回复将继续当前任务”。">
          <State label="等待回复" source="真实"><AskCard question={askStates.waiting.question} answered={false}/></State>
          <State label="已回复" source="真实"><AskCard question={askStates.answered.question} answered/></State>
        </Section>

        <Section id="approval-card" title="审批卡" columns={2} note="焦点在卡片内时按 Y 批准、N 拒绝，也可用 Tab 选中按钮后回车。接口由 W7.2 接入。">
          <State label="待审批" source="合成"><ApprovalCard call={approvalCall} status="pending" onApprove={noop} onReject={noop}/></State>
          <State label="提交中" source="合成"><ApprovalCard call={approvalCall} status="pending" submitting="approve" onApprove={noop} onReject={noop}/></State>
          <State label="已批准" source="合成"><ApprovalCard call={approvalCall} status="approved" decidedAt={PLAN_TOOL_RUNNING_NOW + 4200}/></State>
          <State label="已拒绝" source="合成"><ApprovalCard call={approvalCall} status="rejected" decidedAt={PLAN_TOOL_RUNNING_NOW + 4200}/></State>
          <State label="已失效（运行中断）" source="合成"><ApprovalCard call={approvalCall} status="expired"/></State>
          <State label="待审批（MCP 工具）" source="合成"><ApprovalCard call={approvalMcpCall} status="pending" onApprove={noop} onReject={noop}/></State>
          <State label="可操作示例" source="合成"><InteractiveApproval/></State>
        </Section>

        <Section id="delivery-card" title="交付卡" columns={3}>
          <State label="单文件" source="真实"><DeliveryCard files={deliveryStates.single.files} note={deliveryStates.single.note} onPreview={noop} onDownload={noop}/></State>
          <State label="多文件" source="合成"><DeliveryCard files={deliveryStates.multiple.files} note={deliveryStates.multiple.note} onPreview={noop} onDownload={noop} onDownloadAll={noop}/></State>
          <State label="预览不可用" source="合成"><DeliveryCard files={deliveryStates.previewUnavailable.files} note={deliveryStates.previewUnavailable.note} onPreview={noop} onDownload={noop}/></State>
        </Section>

        <Section id="compaction" title="压缩提示" note="W2 合入后由 compact 事件产生；摘要全文在开发者视图。点击压缩后、结果到达前，时间线末尾显示「正在压缩上下文」。侧栏写「压缩中」。">
          <State label="正在压缩上下文" source="合成"><Surface><RunStatus place="timeline" compacting pendingSend={false} activity={null} streaming={false} running={false}/></Surface></State>
          <State label="一次压缩（自动）" source="合成"><Surface><CompactionNotice beforeTokens={41_236} afterTokens={6_310} summarizedTurns={8} trigger="watermark"/></Surface></State>
          <State label="手动压缩" source="合成"><Surface><CompactionNotice beforeTokens={18_200} afterTokens={9_400} summarizedTurns={4} trigger="manual"/></Surface></State>
        </Section>

        <Section id="attempt" title="失败尝试提示" columns={2} note="W6 的 attempt 事件；失败的请求不进入模型历史。">
          <State label="已重试" source="合成"><Surface><AttemptNotice attempt={1} reason="连接中断，已收到 312 个字符" retried/></Surface></State>
          <State label="最终失败" source="合成"><Surface><AttemptNotice attempt={3} reason="请求超时（120 秒）" retried={false}/></Surface></State>
        </Section>

        <Section id="run-end" title="终态条" note="非 completed 的运行结束方式；失败时可以相同内容再发一次，不删除已有事件。">
          <State label="失败" source="合成"><RunEndBar status="failed" reasonText={runStates.failed.reasonText ?? ''} retryText="附件 inventory.csv 是库存清单……" onRetry={noop}/></State>
          <State label="已停止" source="合成"><RunEndBar status="cancelled" reasonText="你停止了这次运行"/></State>
          <State label="已中断" source="合成"><RunEndBar status="interrupted" reasonText="服务重启导致运行中断"/></State>
          <State label="计划清单与历史翻页" source="合成">
            <PlanListDialog plans={[
              {id: 'earlier', latest: planStates.staged},
              {id: 'latest', latest: planStates.inProgress},
            ]} runs={[]} triggerLabel="查看计划清单"/>
          </State>
        </Section>

        <Section id="context-ring" title="上下文环" columns={3} note="点击圆环查看占用比例、最近请求和会话累计。预算变化和压缩后估算分别按各自口径显示。">
          <State label="无数据" source="合成"><Surface><ContextRing usage={usageStates.none}/></Surface></State>
          <State label="正常" source="真实"><Surface><ContextRing usage={usageStates.normal}/></Surface></State>
          <State label="接近阈值" source="合成"><Surface><ContextRing usage={usageStates.near}/></Surface></State>
          <State label="已压缩" source="合成"><Surface><ContextRing usage={usageStates.compacted}/></Surface></State>
          <State label="压缩后估算" source="合成"><Surface><ContextRing usage={usageStates.postCompactEstimate}/></Surface></State>
          <State label="预算已变" source="合成"><Surface><ContextRing usage={usageStates.configChanged}/></Surface></State>
        </Section>

        <Section id="input-commands" title="输入命令与场景预设" columns={2} note="/ 显示操作+预设+Skill，@ 仅显示预设+Skill；不可用项显示原因。">
          <State label="斜杠菜单 /" source="合成"><Surface className="w-full overflow-hidden rounded-2xl bg-popover p-0 shadow-(--float-shadow)">
            <SlashCommandList
              trigger="/"
              query=""
              context={commandIdle}
              presetCommands={[
                {id: 'preset:preset-ppt', surfaces: ['slash'], keyword: 'preset-ppt', title: '制作 PPT', description: '对齐结构并生成可预览、可导出的演示稿', aliases: [], keywords: [], icon: Presentation, activeTag: '当前', available: () => ({available: true}), run: noop},
                {id: 'preset:preset-excel', surfaces: ['slash'], keyword: 'preset-excel', title: '清洗 Excel', description: '整合多表、修复口径并核算关键汇总', aliases: [], keywords: [], icon: Table, available: () => ({available: true}), run: noop},
              ]}
              activeId="plan"
              onActiveIdChange={noop}
              onRun={noop}
            />
          </Surface></State>
          <State label="@ 预设与 Skill 菜单" source="合成"><Surface className="w-full overflow-hidden rounded-2xl bg-popover p-0 shadow-(--float-shadow)">
            <SlashCommandList
              trigger="@"
              query=""
              context={commandIdle}
              presetCommands={[
                {id: 'preset:preset-ppt', surfaces: ['slash'], keyword: 'preset-ppt', title: '制作 PPT', description: '对齐结构并生成可预览、可导出的演示稿', aliases: [], keywords: [], icon: Presentation, activeTag: '当前', available: () => ({available: true}), run: noop},
                {id: 'preset:preset-emotional-support', surfaces: ['slash'], keyword: 'preset-emotional-support', title: '情绪疏导', description: '先接住压力与内耗，平稳后再理清头绪', aliases: [], keywords: [], icon: HeartHandshake, available: () => ({available: true}), run: noop},
              ]}
              activeId="preset:preset-ppt"
              onActiveIdChange={noop}
              onRun={noop}
            />
          </Surface></State>
          <State label="场景卡片与胶囊" source="合成" className="lg:col-span-2">
            <PresetShowcaseFixture/>
          </State>
          <State label="全部可用" source="合成"><Surface className="inline-flex"><PlusCommandMenu context={commandIdle}/></Surface></State>
          <State label="运行中（Plan 与压缩不可用）" source="合成"><Surface className="inline-flex"><PlusCommandMenu context={commandRunning}/></Surface></State>
          <State label="无运行历史（压缩不可用）" source="合成"><Surface className="inline-flex"><PlusCommandMenu context={commandNoRuns}/></Surface></State>
          <State label="计划模式标记" source="合成">
            <span className="inline-flex h-7 items-center rounded-md border border-signal/30 bg-signal-soft/50 px-2 text-xs font-medium text-signal">
              计划模式
            </span>
          </State>
        </Section>

        <Section id="voice-toolbar" title="语音输入工具栏" columns={2}>
          {VOICE_TOOLBAR_STATES.map(({label, phase, seconds, error}) => (
            <State key={label} label={label} source="合成">
              <Surface><div className="composer-actions flex items-center">
                <VoiceToolbar phase={phase} seconds={seconds} levels={voiceLevelsFixture} error={error}
                  localSetup={<VoiceModelStatus model={voiceModelFixture('not_installed')} compact/>}/>
              </div></Surface>
            </State>
          ))}
        </Section>

        <Section id="session-item" title="会话列表项" note="一行：标题在左，时间在右。运行中和压缩中显示旋转图标，等你回复、等你批准、失败和已中断显示状态图标，替换时间；状态词只在悬停提示和读屏名称里。完成时用户不在该会话，时间前加圆点，打开后消失。尚无运行、已查看的完成和已停止只显示时间。">
          <div className="w-[22.5rem] max-w-full space-y-3 rounded-lg bg-sidebar p-2">
            <State label="运行中" source="合成"><SessionItem session={sessionItemStates.running} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="尚无运行" source="合成"><SessionItem session={sessionItemStates.pending} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="等你回复" source="合成"><SessionItem session={sessionItemStates.waiting} waitKind="reply" isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="等你批准" source="合成"><SessionItem session={sessionItemStates.waiting} waitKind="approval" isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="等你（原因未知）" source="合成"><SessionItem session={sessionItemStates.waiting} waitKind={null} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="失败" source="合成"><SessionItem session={sessionItemStates.failed} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="已中断" source="合成"><SessionItem session={sessionItemStates.interrupted} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="已完成" source="真实"><SessionItem session={sessionItemStates.completed} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="已完成，未查看" source="合成"><SessionItem session={sessionItemStates.completedUnread} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="压缩中" source="合成"><SessionItem session={sessionItemStates.completed} isActive compacting onClick={noop} onDelete={noop}/></State>
            <State label="已停止" source="合成"><SessionItem session={sessionItemStates.cancelled} isActive={false} onClick={noop} onDelete={noop}/></State>
            <State label="选中" source="真实"><SessionItem session={sessionItemStates.completed} isActive onClick={noop} onDelete={noop}/></State>
            <State label="长标题" source="合成"><SessionItem session={sessionItemStates.longTitle} isActive={false} onClick={noop} onDelete={noop}/></State>
          </div>
        </Section>

        <Section id="context-menus" title="右键菜单与文件夹工具栏" columns={2}>
          <State label="会话行的两个操作入口" source="合成">
            <Surface><SessionItem session={{...sessionItemStates.completed, title: '讨论记录'}} isActive={false} onClick={noop} onRename={noop} onDelete={noop}/></Surface>
          </State>
          <State label="工作区与归档工作区" source="合成">
            <Surface className="space-y-1">
              {[menuWorkspace, {...menuWorkspace, id: 'archived-menu', name: '已完成的资料', status: 'archived' as const}].map(workspace =>
                <WorkspaceRowActions key={workspace.id} workspace={workspace} canReveal onReveal={noop} onRename={noop} onArchive={noop} onDelete={noop}>
                  <button type="button" className="workspace-directory-row w-full text-left">
                    <Folder className="size-4 text-muted-foreground" aria-hidden/><span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                    <WorkspaceStatus workspace={workspace} compact/>
                  </button>
                </WorkspaceRowActions>)}
            </Surface>
          </State>
          <State label="文件夹操作、条目菜单与目录重试" source="合成"><FolderToolsFixture/></State>
          <State label="编辑与选中文字的系统菜单" source="合成"><Surface className="space-y-3">
            <Input defaultValue="可编辑文字" aria-label="右键编辑检查"/>
            <p className="select-text text-sm">选中这段文字可使用系统菜单复制。</p>
          </Surface></State>
        </Section>

        <Section id="settings-list" title="设置列表项" columns={2} note="MCP 与 A2A 列表的启用开关、连接状态与配置摘要；工具策略分区是 W7.2 的占位。开发库当前没有配置服务器，这里全部是合成数据。">
          <State label="MCP：已连接、已停用、不可用" source="合成">
            <Surface className="px-4 py-0">
              <ul className="divide-y">
                {settingsListStates.mcp.map((server) => (
                  <McpServerRow key={server.server_name} server={server} onToggle={noop} onDelete={noop}/>
                ))}
              </ul>
            </Surface>
          </State>
          <State label="A2A：已连接、不可用" source="合成">
            <Surface className="px-4 py-0">
              <ul className="divide-y">
                {settingsListStates.a2a.map((server) => (
                  <A2aServerRow key={server.id} server={server} onToggle={noop} onDelete={noop}/>
                ))}
              </ul>
            </Surface>
          </State>
          <State label="工具策略：默认规则加一条 MCP 服务器与一条函数规则" source="合成">
            <Surface><ToolPolicySection form={toolPolicyFixture}/></Surface>
          </State>
        </Section>

        <Section id="settings-general-preview" title="通用设置预览">
          <State label="延迟读取与独立保存 · 本机执行首次写入模拟失败" source="合成" className="w-full max-w-[680px]"><GeneralSettingsFixture/></State>
        </Section>

        <Section id="settings-voice-preview" title="语音设置预览">
          <State label="远程未配置，可切换查看本地和关闭状态" source="合成" className="w-full max-w-[680px]"><VoiceSettingsFixture/></State>
        </Section>

        <Section id="settings-appearance" title="外观设置">
          <State label="主题、配色方案、字号与工作台宽度" source="合成" className="w-full max-w-[680px]"><AppearanceFixture/></State>
          <State label="启动画面（极简 Logo + Loading）" source="合成" className="w-full max-w-[680px]">
            <div className="h-72 overflow-hidden rounded-xl border">
              <StartupScreen embedded/>
            </div>
          </State>
        </Section>

        <Section id="settings-providers" title="模型提供商">
          <State label="列表与详情 · 上游不可用的连接会模拟一次外部写入冲突" source="合成" className="w-full max-w-[680px]"><ProviderSettingsFixture/></State>
        </Section>

        <Section id="collapsible" title="折叠组件" note="设置页与公共折叠共用的展开收起原语：两种箭头、受控与非受控、收起后的可访问性状态。示例为合成数据。">
          <State label="非受控与受控触发器" source="合成" className="w-full max-w-[680px]"><CollapsibleFixture/></State>
        </Section>

        <Section id="composed" title="组合：真实会话" columns={2} note="同一次走查任务在运行中与完成后的样子：状态条、时间线、计划条与上下文环一起出现。页面布局在阶段二接入数据时重组。">
          <State label="运行中（截到 shell_execute）" source="真实">
            <FixtureClock at={PLAN_TOOL_RUNNING_NOW}>
              <ComposedSession
                items={planToolRunning.timeline}
                runs={planToolRunning.runs}
                plan={<PlanBar plan={planToolRunning.plan} runStatus="running"/>}
                usage={<ContextRing usage={planToolRunning.usage}/>}
              />
            </FixtureClock>
          </State>
          <State label="已完成" source="真实">
            <FixtureClock at={PLAN_WALKTHROUGH_NOW}>
              <ComposedSession
                items={planWalkthrough.timeline}
                runs={planWalkthrough.runs}
                plan={null}
                usage={<ContextRing usage={planWalkthrough.usage}/>}
              />
            </FixtureClock>
          </State>
        </Section>
      </main>
    </div>
  )
}
