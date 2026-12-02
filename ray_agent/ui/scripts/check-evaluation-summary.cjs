/* eslint-disable @typescript-eslint/no-require-imports */
// 验证实际页面使用的对比口径，包括单次、重复和异常。
const assert = require('node:assert/strict')
const {createLoader} = require('./workspace-loader.cjs')

const {batchKpis, batchScorecard, batchSidebarDisplay, blindReviewSummary, caseScore, caseSummary, elapsed, evaluationModeLabel, evaluationModes, groupStats, pairComparison, timingChange} = createLoader()('src/lib/evaluation-summary.ts')
const run = (side, repetition, elapsedMs, outcome = 'passed', extra = {}) => ({
  case_id: 'ppt', side, repetition, outcome,
  ...(elapsedMs == null ? {} : {metrics: {elapsed_ms: elapsedMs}}), ...extra,
})
const batch = (results, repeats = 1, state = 'completed', baseline = 'old') => ({
  id: '00000000-0000-0000-0000-000000000002',
  cases: ['ppt'],
  baseline, repeats, state, results,
})

const complete = caseSummary(batch([run('baseline', 1, 232200), run('candidate', 1, 181100)]), 'ppt')
assert.equal(complete.label, '两版通过')
assert.equal(elapsed(complete.baseTime), '3 分 52 秒')
assert.equal(elapsed(complete.currentTime), '3 分 1 秒')
assert.equal(timingChange(complete.delta), '快 51 秒')
assert.equal(elapsed(119900), '2 分 0 秒')

const repeated = caseSummary(batch([
  run('baseline', 1, 4000), run('baseline', 2, 6000),
  run('candidate', 1, 9000), run('candidate', 2, 2000),
], 2), 'ppt')
assert.equal(repeated.label, '通过 2/2 → 2/2')
assert.equal(repeated.baseTime, 5000)
assert.equal(repeated.currentTime, 5500)

const failure = caseSummary(batch([
  run('baseline', 1, 4000),
  run('candidate', 1, 6400, 'failed', {checks: [{label: 'PDF 正文', detail: '未找到复访日期', passed: false}]}),
]), 'ppt')
assert.equal(failure.label, '当前未通过')
assert.equal(failure.reason, '当前 · PDF 正文：未找到复访日期')
assert.equal(failure.tone, 'failed')

const interrupted = caseSummary(batch([
  run('baseline', 1, 6000), run('candidate', 1, 1000, 'error', {note: '模型连接中断'}),
]), 'ppt')
assert.equal(interrupted.label, '1 次运行异常')
assert.equal(interrupted.currentTime, null)
assert.equal(interrupted.delta, null)

const partial = caseSummary(batch([run('baseline', 1, 4000)], 1, 'running'), 'ppt')
assert.equal(partial.label, '已记录 1/2')
assert.equal(partial.delta, null)
assert.equal(caseSummary(batch([run('candidate', 1, 4000)], 1, 'completed', null), 'ppt').label, '通过')

const kpiBatch = {
  id: '00000000-0000-0000-0000-000000000002',
  cases: ['ppt', 'excel'],
  repeats: 1,
  state: 'completed',
  baseline: 'v0.0.1',
  revealed: false,
  reviews: [{case_id: 'ppt', repetition: 1, vote: 'A', resolved_winner: 'candidate'}],
  results: [
    run('baseline', 1, 10000, 'passed', {metrics: {elapsed_ms: 10000}}),
    run('candidate', 1, 8000, 'passed', {
      metrics: {
        elapsed_ms: 8000, first_model_ms: 500, output_tps: 40,
        input_tokens: 1000, cached_tokens: 600, first_turn_input_tokens: 800, cost_nano_usd: 2000000,
      },
      judge: {judge_model: 'j', overall: 4.5},
    }),
    run('baseline', 1, 9000, 'passed', {case_id: 'excel'}),
    run('candidate', 1, 7000, 'failed', {case_id: 'excel', metrics: {elapsed_ms: 7000, input_tokens: 1000, cached_tokens: 200}}),
  ],
}
const kpi = batchKpis(kpiBatch)
assert.equal(kpi.candPassed, 1)
assert.equal(kpi.candFailed, 1)
assert.equal(kpi.passDelta, -1)
assert.equal(kpi.cacheHitRate, 0.4)
assert.equal(kpi.judgeAvg, 4.5)
assert.equal(kpi.blind.revealed, false)
assert.equal(kpi.blind.candidateWins, 0)
assert.equal(blindReviewSummary({...kpiBatch, revealed: true}).candidateWins, 1)

const groups = groupStats(kpiBatch, {
  cases: [
    {id: 'ppt', title: 'PPT', criteria: '', group: 'production'},
    {id: 'excel', title: 'Excel', criteria: '', group: 'ablation'},
  ],
  groups: [
    {id: 'production', title: '制作', description: '', order: 1},
    {id: 'ablation', title: '消融', description: '', order: 2},
  ],
})
assert.equal(groups.length, 2)
assert.equal(groups[0].passed, 1)
assert.equal(groups[1].failed, 1)

// 验证 100 分 5 阶段累加评分体系（全量 14 题 = 30+20+20+15+15、部分分封顶、异常/等待得 0 分、子集折算）
const all14Catalog = {
  groups: [
    {id: 'production', title: '重制作与脏材料', description: '', order: 1, max_score: 30},
    {id: 'ablation', title: '自由 vs 预设消融', description: '', order: 2, max_score: 20},
    {id: 'interactive', title: '多轮交互与对话轮廓', description: '', order: 3, max_score: 20},
    {id: 'workspace', title: '工作区记忆与边界', description: '', order: 4, max_score: 15},
    {id: 'context', title: '上下文与缓存稳定性', description: '', order: 5, max_score: 15},
  ],
  cases: [
    {id: 'A1-excel-dirty', title: 'A1', criteria: '', group: 'production', max_score: 10},
    {id: 'A2-ppt-update', title: 'A2', criteria: '', group: 'production', max_score: 10},
    {id: 'A3-web-shift', title: 'A3', criteria: '', group: 'production', max_score: 10},
    {id: 'B1-ablation-ppt', title: 'B1', criteria: '', group: 'ablation', max_score: 7},
    {id: 'B2-ablation-excel', title: 'B2', criteria: '', group: 'ablation', max_score: 7},
    {id: 'B3-ablation-brief', title: 'B3', criteria: '', group: 'ablation', max_score: 6},
    {id: 'C1-emotion-empathy', title: 'C1', criteria: '', group: 'interactive', max_score: 6},
    {id: 'C2-emotion-crisis', title: 'C2', criteria: '', group: 'interactive', max_score: 8},
    {id: 'C3-interview-mock', title: 'C3', criteria: '', group: 'interactive', max_score: 6},
    {id: 'D1-ws-memory-style', title: 'D1', criteria: '', group: 'workspace', max_score: 5},
    {id: 'D2-ws-doc-citation', title: 'D2', criteria: '', group: 'workspace', max_score: 5},
    {id: 'D3-ws-boundary-guard', title: 'D3', criteria: '', group: 'workspace', max_score: 5},
    {id: 'E1-skill-cache-hit', title: 'E1', criteria: '', group: 'context', max_score: 7},
    {id: 'E2-long-compact', title: 'E2', criteria: '', group: 'context', max_score: 8},
  ],
}
const fullScoreBatch = {
  id: '00000000-0000-0000-0000-000000000010',
  model: 'gpt-6.2-sol',
  candidate: 'v0.0.1-dev',
  cases: all14Catalog.cases.map(c => c.id),
  repeats: 1,
  state: 'completed',
  results: [
    ...all14Catalog.cases.slice(0, 12).map(c => ({
      case_id: c.id, side: 'candidate', repetition: 1, outcome: 'passed',
      metrics: {elapsed_ms: 1000}, checks: [{label: 'ok', passed: true, detail: 'ok'}],
    })),
    {
      case_id: 'E1-skill-cache-hit', side: 'candidate', repetition: 1, outcome: 'error',
      note: '异常', checks: [{label: 'ok', passed: true, detail: '假绿不计分'}],
    },
    {
      case_id: 'E2-long-compact', side: 'candidate', repetition: 1, outcome: 'failed',
      checks: [
        {label: '压缩', passed: false, detail: '0'},
        {label: '硬约束保留', passed: true, detail: '全部保留'},
      ],
    },
  ],
}
const fullScorecard = batchScorecard(fullScoreBatch, all14Catalog)
assert.equal(fullScorecard.maxPossible, 100)
assert.equal(fullScorecard.isFullSuite, true)
assert.deepEqual(fullScorecard.stages.map(s => s.maxPossible), [30, 20, 20, 15, 15])
assert.equal(caseScore(fullScoreBatch, 'E1-skill-cache-hit', all14Catalog).earned, 0)
// E2: floor(8 * 0.6 * 1/2) = 2
assert.equal(caseScore(fullScoreBatch, 'E2-long-compact', all14Catalog).earned, 2)
assert.equal(fullScorecard.earned, 85 + 2)
assert.equal(fullScorecard.stages.reduce((sum, s) => sum + s.earned, 0), fullScorecard.earned)

// 验证总耗时、阶段耗时、单任务消耗与上游风控归因
const usageBatch = {
  id: '00000000-0000-0000-0000-000000000011',
  model: 'gpt-6.2-sol',
  candidate: 'v0.0.1-dev',
  cases: ['A1-excel-dirty', 'C2-emotion-crisis'],
  repeats: 1,
  state: 'completed',
  results: [
    {
      case_id: 'A1-excel-dirty', side: 'candidate', repetition: 1, outcome: 'passed',
      metrics: {
        elapsed_ms: 25893, model_requests: 8, tool_calls: 11,
        input_tokens: 102807, peak_input_tokens: 17693, output_tokens: 2585, cost_nano_usd: 87489600,
      },
      trace: {compaction_count: 0, tool_error_count: 1},
    },
    {
      case_id: 'C2-emotion-crisis', side: 'candidate', repetition: 1, outcome: 'error',
      note: '模型响应失败 (upstream_error): Upstream access forbidden, please contact administrator',
      metrics: {elapsed_ms: 4569, model_requests: 1, tool_calls: 0},
      trace: {compaction_count: 2, tool_error_count: 0},
    },
  ],
}
const usageKpi = batchKpis(usageBatch)
assert.equal(usageKpi.totalElapsedMs, 25893 + 4569)
assert.equal(usageKpi.totalModelRequests, 9)
assert.equal(usageKpi.totalToolCalls, 11)
assert.equal(usageKpi.totalCompactions, 2)
assert.equal(usageKpi.totalInputTokens, 102807)
assert.equal(usageKpi.totalOutputTokens, 2585)
const usageScorecard = batchScorecard(usageBatch, all14Catalog)
assert.equal(usageScorecard.stages[0].elapsedMs, 25893)
assert.equal(usageScorecard.stages[1].elapsedMs, 4569)
const a1Score = caseScore(usageBatch, 'A1-excel-dirty', all14Catalog)
assert.equal(a1Score.usage.modelRequests, 8)
assert.equal(a1Score.usage.toolErrors, 1)
assert.equal(a1Score.usage.peakInputTokens, 17693)
const c2Score = caseScore(usageBatch, 'C2-emotion-crisis', all14Catalog)
assert.equal(c2Score.isUpstreamBlocked, true)
assert.equal(c2Score.usage.compactionCount, 2)

// 验证历史批次侧栏不再重复显示两个 v0.0.1-dev 且优先展示完整模型名
const unnamedSingle = batchSidebarDisplay({id: 'b1', model: 'gpt-6.2-sol', candidate: 'v0.0.1-dev', baseline: null})
assert.equal(unnamedSingle.primaryTitle, 'gpt-6.2-sol')
assert.equal(unnamedSingle.versionChip, 'v0.0.1-dev')
assert.equal(unnamedSingle.secondaryModel, null)

const versionCompare = batchSidebarDisplay({id: 'b2', model: 'deepseek-flash', candidate: 'v0.0.2', baseline: 'v0.0.1'})
assert.equal(versionCompare.primaryTitle, 'v0.0.1 → v0.0.2')
assert.equal(versionCompare.versionChip, null)
assert.equal(versionCompare.secondaryModel, 'deepseek-flash')

// 验证 1.0.1 bare 模式、单变量消融标签与首轮载荷/耗时/分差计算
assert.equal(evaluationModes.bare, '裸模型基线')
assert.equal(evaluationModeLabel({mode: 'bare'}), '裸模型基线')
assert.equal(evaluationModeLabel({mode: 'preset_ablation'}), '自由 vs 预设消融')
assert.equal(evaluationModeLabel({mode: 'preset_ablation', ablation_mode: 'preset_body_only'}), '单变量预设正文消融')
const bareCmp = pairComparison(
  {case_id: 'A3-web-shift', side: 'candidate', repetition: 1, outcome: 'passed', metrics: {elapsed_ms: 9000, input_tokens: 18000, first_turn_input_tokens: 9000}, trace: {first_turn_prompt_tokens: 9000}},
  {case_id: 'A3-web-shift', side: 'baseline', repetition: 1, outcome: 'failed', checks: [{label: 'a', passed: false, detail: ''}], metrics: {elapsed_ms: 6000, input_tokens: 450, first_turn_input_tokens: 450}, trace: {first_turn_prompt_tokens: 450}},
  10,
)
assert.equal(bareCmp.firstPromptRatio, 20)
assert.equal(bareCmp.totalInputRatio, 40)
assert.equal(bareCmp.elapsedDeltaMs, 3000)
assert.equal(bareCmp.scoreDelta, 10)
const errCmp = pairComparison(
  {case_id: 'A3-web-shift', side: 'candidate', repetition: 1, outcome: 'error', metrics: {elapsed_ms: 1000}},
  {case_id: 'A3-web-shift', side: 'baseline', repetition: 1, outcome: 'passed', metrics: {elapsed_ms: 1000, input_tokens: 0}},
  10,
)
assert.equal(errCmp.firstPromptRatio, null)
assert.equal(errCmp.scoreDelta, null)

// 验证 Dialog 与 Sheet 内的 <Select> 下拉菜单挂载在模态容器内部、1 次点击空白即关闭、父滚动即关闭且 Dialog 不再使用 translate 偏移
const React = require('react')
const {setupDom} = require('./dom-env.cjs')

async function checkOverlaySelects() {
  const {document, window, act, flush, createRoot} = setupDom()
  const load = createLoader({'./settings-row.css': {}})
  const {Dialog, DialogContent, DialogDescription, DialogTitle, DIALOG_PANEL_CLASS} = load('src/components/ui/dialog.tsx')
  const {Sheet, SheetContent, SheetDescription, SheetTitle} = load('src/components/ui/sheet.tsx')
  const {SettingsRow} = load('src/components/settings/settings-row.tsx')
  const {Select} = load('src/components/ui/select.tsx')

  assert.ok(!DIALOG_PANEL_CLASS.includes('translate-x-[-50%]'), 'Dialog 面板不应残留 translate 偏移以防 fixed 下拉错位')

  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)

  let selectedInDialog = 'model-a'
  await act(async () => {
    root.render(
      React.createElement(Dialog, {open: true},
        React.createElement(DialogContent, {onInteractOutside: e => e.preventDefault()},
          React.createElement(DialogTitle, null, 't'),
          React.createElement(DialogDescription, null, 'd'),
          React.createElement('div', {id: 'dialog-scroll', style: {overflowY: 'auto'}},
            React.createElement('div', {id: 'dialog-blank'}, 'blank'),
            React.createElement(SettingsRow, {
              id: 'eval-model-row',
              htmlFor: 'eval-dialog-select',
              title: '候选模型',
              control: React.createElement(Select, {
                id: 'eval-dialog-select',
                label: '候选模型',
                value: selectedInDialog,
                options: [{id: 'model-a', label: 'model-a'}, {id: 'model-b', label: 'model-b'}],
                onChange: next => { selectedInDialog = next },
              }),
            }),
          ),
        ),
      ),
    )
    await flush()
  })

  const rowLabel = document.getElementById('eval-model-row-title')
  assert.ok(rowLabel && rowLabel.className.includes('inline-block'), 'SettingsRow label 应为 inline-block 避免整行空白吞掉点击')

  const dialogTrigger = document.getElementById('eval-dialog-select')
  assert.ok(dialogTrigger)
  await act(async () => {
    dialogTrigger.click()
    await flush()
  })
  const dialogPopover = document.querySelector('[data-slot="dialog-content"] [data-slot="popover-content"]')
  assert.ok(dialogPopover, 'Dialog 内的 Select 下拉列表应挂载在 dialog-content 容器内部')

  // 点击关联 label 模拟真实浏览器 pointerdown + label click 链：应关闭而不是先关后重开
  await act(async () => {
    rowLabel.dispatchEvent(new window.PointerEvent('pointerdown', {bubbles: true, pointerType: 'mouse'}))
    rowLabel.click()
    await flush()
  })
  assert.equal(document.querySelector('[data-slot="popover-content"]'), null, '点击关联 label 应一次关闭 Select 而不重开')

  // 再次打开后点击弹窗内部空白：1 次点击即关闭
  await act(async () => { dialogTrigger.click(); await flush() })
  assert.ok(document.querySelector('[data-slot="popover-content"]'))
  await act(async () => {
    document.getElementById('dialog-blank').dispatchEvent(new window.PointerEvent('pointerdown', {bubbles: true, pointerType: 'mouse'}))
    await flush()
  })
  assert.equal(document.querySelector('[data-slot="popover-content"]'), null, '点击弹窗内空白应一次关闭 Select')

  // 再次打开并模拟父容器滚动：立即关闭，防止漂移溢出
  await act(async () => { dialogTrigger.click(); await flush() })
  assert.ok(document.querySelector('[data-slot="popover-content"]'))
  await act(async () => {
    document.getElementById('dialog-scroll').dispatchEvent(new window.Event('scroll', {bubbles: false}))
    await flush()
  })
  assert.equal(document.querySelector('[data-slot="popover-content"]'), null, '滚动外层容器应关闭 Select')

  // 再次打开并选择 model-b
  await act(async () => { dialogTrigger.click(); await flush() })
  const reopenedPopover = document.querySelector('[data-slot="dialog-content"] [data-slot="popover-content"]')
  const optionB = Array.from(reopenedPopover.querySelectorAll('[role="option"]')).find(el => el.textContent === 'model-b')
  assert.ok(optionB)
  await act(async () => {
    optionB.click()
    await flush()
  })
  assert.equal(selectedInDialog, 'model-b')

  let selectedInSheet = 'A1'
  await act(async () => {
    root.render(
      React.createElement(Sheet, {open: true},
        React.createElement(SheetContent, {side: 'right'},
          React.createElement(SheetTitle, null, 's'),
          React.createElement(SheetDescription, null, 'd'),
          React.createElement(Select, {
            id: 'eval-sheet-select',
            label: '切换用例',
            value: selectedInSheet,
            options: [{id: 'A1', label: 'A1'}, {id: 'A2', label: 'A2'}],
            onChange: next => { selectedInSheet = next },
          }),
        ),
      ),
    )
    await flush()
  })

  const sheetTrigger = document.getElementById('eval-sheet-select')
  assert.ok(sheetTrigger)
  await act(async () => {
    sheetTrigger.click()
    await flush()
  })
  const sheetPopover = document.querySelector('[data-slot="sheet-content"] [data-slot="popover-content"]')
  assert.ok(sheetPopover, 'Sheet 内的 Select 下拉列表应挂载在 sheet-content 容器内部')
  const optionA2 = Array.from(sheetPopover.querySelectorAll('[role="option"]')).find(el => el.textContent === 'A2')
  assert.ok(optionA2)
  await act(async () => {
    optionA2.click()
    await flush()
  })
  assert.equal(selectedInSheet, 'A2')

  await act(async () => { root.unmount() })
}

checkOverlaySelects().then(() => {
  console.log('评测汇总口径及弹窗下拉容器检查通过')
}).catch(err => {
  console.error(err)
  process.exit(1)
})
