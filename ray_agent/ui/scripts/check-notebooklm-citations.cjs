/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require('node:assert/strict');
const {createLoader} = require('./workspace-loader.cjs');

const {
  CITATION_HOVER_DELAY_MS,
  CITATION_CLOSE_GRACE_MS,
  citationIdentifiers,
  resolveRunCitations,
  createCitationHoverController,
} = createLoader()('src/lib/run-citations.ts');

// 1. 三类来源（文件片段、记忆、会话摘要）统一编号、保序去重、忽略未登记来源。
const text = [
  '条款见 [出处](#rayagent-source-doc_1)，决定来自 [出处](#rayagent-source-mem_1)，',
  '背景参考 [出处](#rayagent-source-sum_1)，再次提到 [出处](#rayagent-source-doc_1)，',
  '以及伪造标识 [出处](#rayagent-source-unknown_9)。',
].join('');

const ids = citationIdentifiers(text);
assert.deepEqual(ids, ['doc_1', 'mem_1', 'sum_1', 'unknown_9']);

const sources = [
  {source_type: 'memory', source_id: 'mem_1', source_version: 2},
  {source_type: 'document_chunk', source_id: 'doc_1', source_version: 1},
  {source_type: 'session_summary', source_id: 'sum_1', source_version: 3},
];
const resolved = resolveRunCitations(ids, sources);
assert.deepEqual(
  resolved.map(item => [item.source_type, item.source_id, item.source_version]),
  [
    ['document_chunk', 'doc_1', 1],
    ['memory', 'mem_1', 2],
    ['session_summary', 'sum_1', 3],
  ],
  '正文与底栏共享三类来源的统一 1-based 顺序并过滤未登记 ID',
);

// 2. 150ms 悬停防抖、不足 150ms 离开取消、悬停桥接移入卡片、单击立即关闭。
assert.equal(CITATION_HOVER_DELAY_MS, 150);

function createFakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map();
  return {
    timers: {
      setTimeout(fn, ms) {
        const id = nextId++;
        tasks.set(id, {at: now + ms, fn});
        return id;
      },
      clearTimeout(id) {
        tasks.delete(id);
      },
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, task] of tasks.entries()) {
          if (task.at <= target && (!earliest || task.at < earliest.task.at)) {
            earliest = {id, task};
          }
        }
        if (!earliest) break;
        now = earliest.task.at;
        tasks.delete(earliest.id);
        earliest.task.fn();
      }
      now = target;
    },
  };
}

const states = [];
const clock = createFakeClock();
const ctrl = createCitationHoverController(open => states.push(open), {timers: clock.timers});

// 149ms 内离开：取消打开
ctrl.enterTrigger();
clock.advance(149);
assert.deepEqual(states, [], '未满 150ms 不得提前打开');
ctrl.leaveTrigger();
clock.advance(50);
assert.deepEqual(states, [], '150ms 前离开必须取消打开');

// 悬停满 150ms 打开；离开触发器 60ms 内移入卡片保持打开；移出卡片超过宽限后关闭
ctrl.enterTrigger();
clock.advance(150);
assert.deepEqual(states, [true], '悬停满 150ms 后打开预览卡片');
ctrl.leaveTrigger();
clock.advance(Math.floor(CITATION_CLOSE_GRACE_MS / 2));
ctrl.enterCard();
clock.advance(CITATION_CLOSE_GRACE_MS * 2);
assert.deepEqual(states, [true], '鼠标移入预览卡片后保持打开');
ctrl.leaveCard();
clock.advance(CITATION_CLOSE_GRACE_MS);
assert.deepEqual(states, [true, false], '移出卡片并超过缓冲后关闭');

// 单击直达：立即取消待触发计时或关闭已开卡片
ctrl.enterTrigger();
clock.advance(80);
ctrl.closeNow();
clock.advance(200);
assert.deepEqual(states, [true, false], '单击后立即取消未触发的悬停计时');

ctrl.dispose();
console.log('check-notebooklm-citations: 通过');
