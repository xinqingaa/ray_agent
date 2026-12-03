/* eslint-disable @typescript-eslint/no-require-imports */
const assert=require('node:assert/strict');
const {createLoader}=require('./workspace-loader.cjs');
const {groupProcessBlocks,processSettled,processBlockOpen,processSummary,foldSettledRuns,
  collectExecutionStats,formatExecutionHeader,formatDevToolTarget,isInternalToolCall,buildNormalMilestones}=createLoader()('src/lib/process-blocks.ts');

assert.equal(formatDevToolTarget('/Users/demo/ws/docs-to-edit/a.md', '/Users/demo/ws'), 'docs-to-edit/a.md');
assert.equal(formatDevToolTarget('http://127.0.0.1:43210/s/tok/index.html', '/Users/demo/ws'), 'preview:/index.html');
assert.equal(isInternalToolCall({name: 'enable_capabilities'}), true);
assert.equal(isInternalToolCall({name: 'read_file'}), false);

const call = (callId, name, family, startedAt, status = 'succeeded', error) => ({
  callId, name, family, startedAt, status, verb: `调用 ${name}`, result: error ? {error} : null,
});
const toolRow = (turnIndex, calls) => ({kind: 'tools', id: `tools-${turnIndex}`, runId: 'stats', turnIndex, calls});
const execution = groupProcessBlocks([
  toolRow(1, [call('r1', 'read_file', 'file', 1), call('r2', 'read_document', 'file', 2, 'failed', '文件无法读取')]),
  toolRow(2, [call('s1', 'shell_execute', 'shell', 3, 'running'), call('r3', 'read_file', 'file', 4),
    call('m1', 'secret_tool_name', 'mcp', 5, 'denied', '{"command":"secret"}')]),
]);
const stats = collectExecutionStats(execution, {turns: [
  {index: 1, modelMs: 800, reasoningContent: '有思考文本', toolCallIds: ['r1', 'r2']},
  {index: 2, modelMs: 700, usage: {reasoning: 30}, toolCallIds: ['s1', 'r3', 'm1']},
  {index: 3, modelMs: 9000, reasoningContent: '不属于此过程段', toolCallIds: []},
]});
assert.deepEqual(stats, {turnsCount: 2, toolCount: 5, thinkingMs: 1500, hasRunning: true, hasFailed: true});
assert.equal(formatExecutionHeader(stats, {developer: false, settled: true}), '已完成 · 思考 1.5 秒 · 5 步');
assert.equal(formatExecutionHeader(stats, {developer: false, settled: true, milestoneCount: 4}), '已完成 · 思考 1.5 秒 · 4 步');
assert.equal(formatExecutionHeader(stats, {developer: true, settled: true}), '已完成 · 2 轮模型 · 5 次工具 · 思考 1.5 秒');
assert.equal(formatExecutionHeader(stats, {developer: true, settled: false}), '进行中 · 第 2 轮 · 5 次工具');
assert.equal(formatExecutionHeader(stats, {developer: false, settled: false, liveVerb: '正在读取文件'}), '正在读取文件');
assert.equal(formatExecutionHeader(collectExecutionStats([]), {developer: false, settled: true}), '执行过程');
assert.deepEqual(buildNormalMilestones(execution).map(({label, status, errorNote, inspectCallId}) => [label, status, errorNote, inspectCallId]), [
  ['读取了 2 个文件', 'failed', '文件无法读取', 'r1'],
  ['运行了本机处理', 'running', undefined, undefined],
  ['读取了文件', 'succeeded', undefined, 'r3'],
  ['调用扩展工具', 'stopped', '操作被拒绝', undefined],
]);
const live=[
 {id:'n',kind:'narration',runId:'r',at:1,text:'先看文件',turnIndex:1},
 {id:'t',kind:'tools',runId:'r',at:2,turnIndex:1,calls:[{verb:'读取文件',callId:'c'}]},
];
let rows=groupProcessBlocks(live);
assert.equal(rows.length,1);assert.equal(rows[0].type,'process');assert.equal(rows[0].block.items.length,2);
assert.equal(processSummary(rows[0].block,{counts:true,narration:true}),'1 个工具 · 读取文件','有工具调用时折叠摘要优先显示工具计数与动作，不把过渡旁白放进摘要');
assert.equal(processSummary({id:'n-only',runId:'r',turnIndex:1,items:[live[0]]},{counts:true,narration:true}),'先看文件','无工具调用时保留旁白摘要');
assert.equal(processSettled(live,rows[0].block),false);
assert.equal(processBlockOpen(false,null,false),true);
const settled=[...live,{id:'f',kind:'final',runId:'r',at:3,text:'好',summary:null}];
rows=groupProcessBlocks(settled);
assert.equal(rows.filter(row=>row.type==='process').length,1);
assert.equal(processSettled(settled,rows[0].block),true);
assert.equal(processBlockOpen(true,null,false),false);
assert.equal(processBlockOpen(true,true,false),true);
assert.equal(processBlockOpen(true,null,true),true);
const legacy=[
 {id:'n1',kind:'narration',runId:'r',at:1,text:'a'},
 {id:'t1',kind:'tools',runId:'r',at:2,turnIndex:1,calls:[]},
 {id:'n2',kind:'narration',runId:'r',at:3,text:'b'},
 {id:'t2',kind:'tools',runId:'r',at:4,turnIndex:2,calls:[]},
];
const grouped=groupProcessBlocks(legacy).filter(row=>row.type==='process');
assert.equal(grouped.length,2);
assert.deepEqual(grouped[0].block.items.map(item=>item.id),['n1','t1']);
assert.deepEqual(grouped[1].block.items.map(item=>item.id),['n2','t2']);
const ended=[...live,{id:'end',kind:'run_end',runId:'r',at:4,status:'failed',reason:null,reasonText:'失败',retryText:null}];
assert.equal(processSettled(ended,groupProcessBlocks(ended)[0].block),false,'最新无 final 失败运行保持展开');
assert.equal(foldSettledRuns(groupProcessBlocks(ended))[0].type,'process');
for (const status of ['cancelled', 'interrupted', 'failed']) {
  const twoBlocks = [
    {id:`${status}-n1`,kind:'narration',runId:`r-${status}`,at:1,text:'步骤一',turnIndex:1},
    {id:`${status}-n2`,kind:'narration',runId:`r-${status}`,at:2,text:'步骤二',turnIndex:2},
    {id:`${status}-end`,kind:'run_end',runId:`r-${status}`,at:3,status,reason:null,reasonText:'停止或中断',retryText:null},
  ];
  const twoGrouped = groupProcessBlocks(twoBlocks);
  assert.equal(processSettled(twoBlocks, twoGrouped[0].block), false, `最新 ${status} 运行未产出 final 保持未收拢`);
  assert.deepEqual(foldSettledRuns(twoGrouped).map(r => r.type), ['process', 'process', 'item'], `最新 ${status} 运行不折叠`);
}
const multiLatestDone = [
  {id:'m1',kind:'narration',runId:'r',at:1,text:'步骤一',turnIndex:1},
  {id:'m2',kind:'narration',runId:'r',at:2,text:'步骤二',turnIndex:2},
  {id:'mf',kind:'final',runId:'r',at:3,text:'完成',summary:null},
];
assert.equal(processSettled(multiLatestDone, groupProcessBlocks(multiLatestDone)[0].block), true);
assert.deepEqual(foldSettledRuns(groupProcessBlocks(multiLatestDone)).map(r => r.type), ['fold', 'item'], '最新运行已有 final 时折叠');
const earlierEndedThenNew = [
  {id:'e1a',kind:'narration',runId:'r1',at:1,text:'先做',turnIndex:1},
  {id:'e1b',kind:'narration',runId:'r1',at:2,text:'被停止',turnIndex:2},
  {id:'e1end',kind:'run_end',runId:'r1',at:3,status:'cancelled',reason:null,reasonText:'已停止',retryText:null},
  {id:'u2',kind:'user',runId:'r2',at:4,text:'继续',attachments:[],injected:false},
  {id:'e2a',kind:'narration',runId:'r2',at:5,text:'续接步骤一',turnIndex:1},
  {id:'e2b',kind:'narration',runId:'r2',at:6,text:'再次停止',turnIndex:2},
  {id:'e2end',kind:'run_end',runId:'r2',at:7,status:'cancelled',reason:null,reasonText:'已停止',retryText:null},
];
const mixedGrouped = groupProcessBlocks(earlierEndedThenNew);
assert.equal(processSettled(earlierEndedThenNew, mixedGrouped[0].block), true, '已有新运行后，之前结束的 r1 收拢');
assert.equal(processSettled(earlierEndedThenNew, mixedGrouped[mixedGrouped.length - 2].block), false, '最新无 final 的 r2 保持展开');
assert.deepEqual(foldSettledRuns(mixedGrouped).map(r => r.type), ['fold', 'item', 'item', 'process', 'process', 'item']);
assert.ok(foldSettledRuns(groupProcessBlocks(legacy)).every(row=>row.type==='process'));
const done=[...legacy,{id:'d',kind:'delivery',runId:'r',at:5,files:[],note:''},{id:'f2',kind:'final',runId:'r',at:6,text:'好',summary:null}];
const folded=foldSettledRuns(groupProcessBlocks(done));
assert.deepEqual(folded.map(row=>row.type),['fold','item','item']);
assert.equal(folded[0].fold.rows.length,2);
assert.equal(foldSettledRuns(groupProcessBlocks(settled))[0].type,'process');
console.log('PASS: process blocks group a turn, stay open while running, collapse after final or run end; settled runs fold into one block');

// 用户补充、提问、审批、交付与其他运行都是边界；展开折叠后必须仍是原始时间顺序。
const idsOf = rows => rows.flatMap(row => row.type === 'fold' ? idsOf(row.fold.rows)
  : row.type === 'process' ? row.block.items.map(item => item.id) : [row.item.id]);
for (const kind of ['user', 'ask', 'approval', 'delivery', 'protection']) {
  const before = [
    {id:'p1',kind:'narration',runId:'r',at:1,text:'操作前',turnIndex:1},
    {id:'p2',kind:'narration',runId:'r',at:2,text:'继续检查',turnIndex:2},
    {id:'boundary',kind,runId:'r',at:3},
    {id:'p3',kind:'narration',runId:'r',at:4,text:'按新信息执行',turnIndex:3},
    {id:'p4',kind:'narration',runId:'r',at:5,text:'验证结果',turnIndex:4},
    {id:'final',kind:'final',runId:'r',at:6,text:'完成'},
  ];
  const after = foldSettledRuns(groupProcessBlocks(before));
  assert.deepEqual(after.map(row => row.type), ['fold','item','fold','item']);
  assert.deepEqual(idsOf(after), before.map(item => item.id));
  assert.notEqual(after[0].fold.id, after[2].fold.id, '同一运行不同折叠段必须有独立身份');
}
const interleaved = [
  {id:'r1a',kind:'narration',runId:'r1',at:1,text:'a',turnIndex:1},
  {id:'r2a',kind:'narration',runId:'r2',at:2,text:'b',turnIndex:1},
  {id:'r1b',kind:'narration',runId:'r1',at:3,text:'c',turnIndex:2},
  {id:'r1end',kind:'final',runId:'r1',at:4,text:'完成'},
  {id:'r2end',kind:'final',runId:'r2',at:5,text:'完成'},
];
assert.deepEqual(idsOf(foldSettledRuns(groupProcessBlocks(interleaved))), interleaved.map(item=>item.id));
console.log('PASS: 折叠不跨用户补充、提问、审批、交付或运行边界，顺序与分段身份保持');
