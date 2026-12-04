/* eslint-disable @typescript-eslint/no-require-imports */
// 挂载真实的提示条、最近修改与撤销窗口；仅替换网络、订阅和基础 UI。
const assert = require('node:assert/strict');
const React = require('react');
const {create, act} = require('react-test-renderer');
const {createLoader} = require('./workspace-loader.cjs');
global.IS_REACT_ACT_ENVIRONMENT = true;
const element = (type = 'div') => props => React.createElement(type, props, props.children);
const ui = new Proxy({}, {get: () => element()});
let root, props;
let live = {change: {signal: 0}, requestRefresh: () => {
  live = {...live, change: {signal: live.change.signal + 1}};
  root.update(React.createElement(Harness, props));
}};
const entry = {root_id: 'root', relative_path: 'note.txt', operation: 'modify', writes: 1,
  first_at: 1, last_at: 2, before: null, after: null, current: null,
  status: 'undoable', conflict_reason: null, can_force: false, preview_kind: 'restore'};
let changes = {run_id: 'run', session_id: 'session', session_title: '任务', run_active: false, entries: [entry]};
let runs = [{run_id: 'run', session_id: 'session', session_title: '任务', run_status: 'completed', kind: 'run', changed_files: 1}];
let shellValue = {state: 'not_started', roots: [], entries: [], total: 0, has_more: false};
const historyApi = {
  shellChanges: async (_workspace, _run, offset = 0) => offset ? {...shellValue, entries: [{...shellValue.entries[0], relative_path: 'next.txt'}], has_more: false} : shellValue,
  runChanges: async (_workspace, id) => ({...changes, run_id: id, entries: id === 'undo' ? [entry] : changes.entries}),
  preview: async () => ({kind: 'diff', diff: '-old line\n+new line', truncated: false}),
  undo: async (_workspace, id) => {
    changes = {...changes, entries: [{...entry, status: id === 'undo' ? 'undoable' : 'restored'}]};
    runs = [{...runs[0], run_id: id === 'undo' ? 'undo-2' : 'undo', kind: 'undo'}, ...runs];
    return [{relative_path: 'note.txt', status: 'restored', message: '已恢复', current: null, can_force: false}];
  },
};
const load = createLoader({
  '@/components/ui/icons': new Proxy({}, {get: () => () => null}),
  '@/lib/api/workspace': {historyApi},
  '@/lib/api/fetch': {ApiError: class extends Error {}},
  '@/hooks/use-session-title': {useSessionTitle: () => '任务'},
  '@/providers/workspace-live-provider': {useWorkspaceLive: () => live},
  '@/lib/navigation': {Link: element('a')},
  '@/lib/utils': {cn: (...values) => values.filter(Boolean).join(' '), formatRelativeDate: () => '刚才', formatSidebarTime: () => '14:34'},
  '@/components/preview/action': {PreviewAction: props => React.createElement('button', {type: 'button', 'aria-label': props.label, disabled: props.disabled, onClick: props.onClick}, props.label)},
  '@/components/ui/tooltip': {Tooltip: element(), TooltipTrigger: ({children}) => children, TooltipContent: () => null},
  '@/components/ui/button': {Button: element('button')},
  '@/components/ui/scroll-area': ui,
  '@/components/ui/skeleton': ui,
  '@/components/ui/dialog': {...ui, Dialog: ({open, children}) => open ? React.createElement('section', {role: 'dialog'}, children) : null,
    DialogContent: element(), DialogHeader: element(), DialogTitle: element('h2'), DialogDescription: element(), DialogFooter: element()},
});
const {RunChangesBar, ShellChangesPanel} = load('src/components/workspace/run-changes-bar.tsx');
const {RecentChanges} = load('src/components/workspace/recent-changes.tsx');
const {UndoRunPanel} = load('src/components/workspace/undo-dialog.tsx');
function Harness({workspace, runId = 'run'}) {
  return React.createElement(React.Fragment, null,
    React.createElement(RunChangesBar, {workspace, runId}),
    React.createElement(RecentChanges, {workspaceId: workspace.id, runs}));
}
const text = node => typeof node === 'string' ? node : (node?.children ?? []).map(text).join('');
const click = async label => {
  const buttons = root.root.findAllByType('button').filter(button => text(button) === label);
  assert.equal(buttons.length, 1, label);
  await act(async () => buttons[0].props.onClick());
};
const dialogs = () => root.root.findAllByProps({role: 'dialog'});
async function main() {
  props = {workspace: {id: 'w', status: 'active', folder: {status: 'available'}}};
  await act(async () => {root = create(React.createElement(Harness, props));});
  await click('撤销本次修改');
  await click('撤销选中的 1 项');
  assert.equal(dialogs().length, 1, '提示条消失后仍显示同一个操作结果');
  assert.match(text(dialogs()[0]), /已处理 1 项/);
  assert.equal(root.root.findAllByType('button').filter(button => text(button) === '撤销本次修改').length, 0);
  await click('完成');
  assert.equal(dialogs().length, 0);
  await click('撤回');
  assert.equal(dialogs().length, 1, '从最近修改打开时没有旧窗口叠出');
  assert.match(text(dialogs()[0]), /撤回这次撤销/);
  await click('撤回选中的 1 项');
  assert.equal(dialogs().length, 1, '撤回后原运行再次可撤销，也不复活旧窗口');
  assert.match(text(dialogs()[0]), /已处理 1 项/);
  await click('完成');
  changes = {...changes, entries: [entry]};
  runs = [{run_id: 'undo', session_id: 'session', session_title: '任务', run_status: 'completed', kind: 'undo', changed_files: 1},
    {run_id: 'run', session_id: 'session', session_title: '任务', run_status: 'completed', kind: 'run', changed_files: 1}];
  await act(async () => live.requestRefresh());
  assert.equal(dialogs().length, 0, '文件重新可撤销时不会复活旧窗口');
  await click('撤销本次修改');
  await click('撤回');
  assert.equal(dialogs().length, 1, '另一个入口打开时关掉运行底部的窗口');
  assert.match(text(dialogs()[0]), /撤回这次撤销/);
  await click('取消');
  assert.equal(dialogs().length, 0);
  await click('撤销本次修改');
  await act(async () => {props = {workspace: {...props.workspace, status: 'archived'}}; root.update(React.createElement(Harness, props));});
  assert.equal(dialogs().length, 0);
  await act(async () => {props = {workspace: {...props.workspace, status: 'active'}}; root.update(React.createElement(Harness, props));});
  assert.equal(dialogs().length, 0, '重新可写后不重新打开旧窗口');
  await click('撤销本次修改');
  await act(async () => {props = {...props, runId: 'another-run'}; root.update(React.createElement(Harness, props));});
  assert.equal(dialogs().length, 0, '运行切换后不沿用旧窗口');
  shellValue = {state: 'complete', roots: [{root_id: 'root', kind: 'workspace_folder', partial: true, errors: []}],
    entries: [{root_id: 'root', relative_path: 'script-output.txt', operation: 'unclassified'}], total: 2, has_more: true};
  await act(async () => live.requestRefresh());
  await click('文件变化 2');
  assert.match(text(dialogs()[0]), /可能包含同时发生的外部修改/);
  assert.match(text(dialogs()[0]), /扫描范围不完整/);
  assert.match(text(dialogs()[0]), /不支持撤销/);
  assert.match(text(dialogs()[0]), /未分类/);
  await click('加载更多');
  assert.match(text(dialogs()[0]), /next.txt/);
  shellValue = {...shellValue, state: 'unknown', entries: [], total: 0, has_more: false};
  await act(async () => live.requestRefresh());
  assert.match(text(dialogs()[0]), /没有可确认的执行后清单/);
  assert.equal(dialogs()[0].findAllByType('button').filter(button => /撤销/.test(text(button))).length, 0);
  await act(async () => root.unmount());

  // 内嵌工作台「变更」模式：点击只回调工作台详情切换，不弹出 Modal 遮罩
  const inlineTargets = [];
  changes = {...changes, entries: [entry]};
  shellValue = {state: 'complete', roots: [{root_id: 'root', kind: 'workspace_folder', partial: false, errors: []}],
    entries: [{root_id: 'root', relative_path: 'out.txt', operation: 'create'}], total: 1, has_more: false};
  runs = [{run_id: 'run', session_id: 'session', session_title: '任务', run_status: 'completed', kind: 'run', changed_files: 1}];
  let inlineRoot;
  await act(async () => {
    inlineRoot = create(React.createElement(React.Fragment, null,
      React.createElement(RunChangesBar, {workspace: {id: 'w', status: 'active', folder: {status: 'available'}}, runId: 'run', placement: 'top', onOpenChange: t => inlineTargets.push(t)}),
      React.createElement(RecentChanges, {workspaceId: 'w', runs, onSelectRun: r => inlineTargets.push({kind: 'undo', runId: r.run_id, runKind: r.kind})}),
    ));
  });
  const topEditBtn = inlineRoot.root.findAllByType('button').find(b => text(b).includes('修改 1'));
  await act(async () => topEditBtn.props.onClick({}));
  assert.equal(inlineRoot.root.findAllByProps({role: 'dialog'}).length, 0, '工作台内嵌模式下不弹出撤销 Dialog');
  assert.deepEqual(inlineTargets[0], {kind: 'undo', runId: 'run', runKind: 'run'});
  let backHits = 0;
  let undoPanel;
  await act(async () => {
    undoPanel = create(React.createElement(UndoRunPanel, {workspaceId: 'w', runId: 'run', onBack: () => {backHits += 1}, onChanged: () => {}}));
  });
  const undoBackBtn = undoPanel.root.findAllByType('button').find(b => b.props['aria-label'] === '返回');
  assert.ok(undoBackBtn, '内嵌撤销面板仅保留 < 图标返回按钮');
  assert.match(text(undoPanel.root), /-old line.*\+new line/, '少于两项变更时默认展开红绿 Diff 预览');
  await act(async () => undoBackBtn.props.onClick());
  assert.equal(backHits, 1);
  let shellPanel;
  await act(async () => {
    shellPanel = create(React.createElement(ShellChangesPanel, {workspaceId: 'w', runId: 'run', onBack: () => {backHits += 1}}));
  });
  const shellBackBtn = shellPanel.root.findAllByType('button').find(b => b.props['aria-label'] === '返回');
  assert.ok(shellBackBtn, '内嵌脚本变化面板仅保留 < 图标返回按钮');
  await act(async () => shellBackBtn.props.onClick());
  assert.equal(backHits, 2);
  // 冲突文件在卡片中仅渲染唯一复选框，且 Diff 隐藏 --- 当前 / +++ 撤销后 头行
  const conflictEntry = {...entry, status: 'conflict', conflict_reason: 'modified', can_force: true};
  changes = {...changes, entries: [conflictEntry]};
  historyApi.preview = async () => ({kind: 'diff', diff: '--- 当前\n+++ 撤销后\n@@ -1,1 +1,1 @@\n-old line\n+new line', truncated: false});
  let conflictPanel;
  await act(async () => {
    conflictPanel = create(React.createElement(UndoRunPanel, {workspaceId: 'w', runId: 'run', onBack: () => {}, onChanged: () => {}}));
  });
  assert.equal(conflictPanel.root.findAllByType('input').length, 1, '冲突文件只保留一个复选框');
  const conflictDiffText = text(conflictPanel.root);
  assert.doesNotMatch(conflictDiffText, /--- 当前|\+\+\+ 撤销后/, 'Diff 隐藏原始 git 头行');
  assert.match(conflictDiffText, /-old line.*\+new line/);
  await act(async () => conflictPanel.unmount());

  await act(async () => {inlineRoot.unmount(); undoPanel.unmount(); shellPanel.unmount();});
  console.log('PASS: 撤销窗口状态、内嵌工作台变更与 Shell 观察的截断、未知、分页和无撤销边界');
}
main().catch(error => {console.error(error); process.exitCode = 1;});
