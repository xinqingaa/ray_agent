/* eslint-disable @typescript-eslint/no-require-imports */
// 实际 hook、工具卡与工作台；浏览器存储、网络和基础 UI 为替身。
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const React = require('react'), {create, act} = require('react-test-renderer');
const root = path.resolve(__dirname, '..'), ts = require('typescript'), cache = {};
global.IS_REACT_ACT_ENVIRONMENT = true;
const events = new EventTarget(), storage = new Map(), timers = new Set();
let writeBlocked = false;
const manifests = [];
global.window = {localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key,value) => {if(writeBlocked) throw Error('blocked'); storage.set(key,value)}}, addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events), setInterval: fn => {timers.add(fn); return fn}, clearInterval: fn => timers.delete(fn)};
const ui = new Proxy({}, {get: (_,name) => props => React.createElement(name === 'Button' ? 'button' : 'div', props, props.children)});
function load(file) {
 if(cache[file]) return cache[file]; const exports = {}; cache[file] = exports;
 const code = ts.transpileModule(fs.readFileSync(root+'/src/'+file,'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('require','exports',code)(name => {
  if(name === 'react' || name === 'react/jsx-runtime') return require(name);
  if(name === '@/components/ui/icons') return new Proxy({}, {get:()=>()=>null});
  if(name === '@/lib/navigation') return {Link:props=>React.createElement('a',props,props.children)};
  if(name === 'sonner') return {toast:{error(){}}};
  if(name === '@/lib/utils') return {cn:(...xs)=>xs.filter(Boolean).join(' ')};
  if(name === '@/lib/api/session') return {sessionApi:{}};
  if(name === '@/lib/api/file') return {fileApi:{}};
  if(name === '@/lib/api/memory') return {memoryApi:{contextManifest:runId=>new Promise((resolve,reject)=>manifests.push({runId,resolve,reject}))}};
  if(name === '@/lib/api/preview') return {...load('lib/api/preview.ts'),downloadFileBatch:async ()=>{}};
  if(name === '@/components/run/file-icon') return {previewUnavailableReason:()=>null};
  if(name === './clock') return {useNow:()=>0};
  if(name === '@/components/preview/file-row') return {FileRow:props=>React.createElement('div',{},props.file.filename,props.actions,props.children)};
  if(name === '@/components/markdown-content') return {MarkdownContent:props=>React.createElement('div',{},props.content)};
  if(name.startsWith('@/components/ui/')) return ui;
  if(name.startsWith('@tauri-apps/')) return require(name);
  if(['@/components/workbench/managed-project-pane','@/components/preview/file-preview','@/components/preview/image-preview','@/components/preview/file-row','@/components/preview/action'].includes(name)) return ui;
  const target = name.startsWith('@/') ? name.slice(2) : path.posix.join(path.posix.dirname(file),name);
  const base = path.join(root,'src',target).replace(/\.(?:tsx?|jsx?)$/,'');
  const resolved = ['','.tsx','.ts','/index.tsx','/index.ts'].map(ext=>base+ext).find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
  if(!resolved)throw Error(`找不到模块 ${name}，来源 ${file}`);
  return load(path.relative(path.join(root,'src'),resolved));
 },exports);return exports;
}
const {useDeveloperMode,setDeveloperMode} = load('hooks/use-developer-mode.ts');
let mode;
function Probe(){mode=useDeveloperMode(); return React.createElement('p',{},String(mode.enabled))}
const text = r => JSON.stringify(r.toJSON());
const call = {callId:'private-call-id',family:'shell',verb:'执行命令',toolset:'shell',name:'execute',target:'private-command',startedAt:0,status:'running',raw:{args:{session_id:'shell-session',command:'private-command'},content:{session_id:'shell-session'}},result:{summary:'技术计数'}};

async function checkReferences() {
 const {RunReferences}=load('components/run/run-references.tsx');
 const summary=body=>({instruction_body:body,instruction_version:1,resident_memories:[],retrieval_hits:[],omissions:[]});
 const view=runId=>React.createElement(RunReferences,{runId,replyText:''});
 let reader;
 const toggle=()=>reader.root.findAllByType('button')[0].props.onClick();
 await act(async()=>{reader=create(view('first'))});
 await act(async()=>toggle());
 assert.equal(manifests[0].runId,'first');
 assert.ok(text(reader).includes('正在读取'));
 await act(async()=>reader.update(view('second')));
 await act(async()=>toggle());
 assert.equal(manifests[1].runId,'second');
 await act(async()=>manifests[0].resolve(summary('上次运行正文')));
 assert.ok(!text(reader).includes('上次运行正文'));
 await act(async()=>manifests[1].reject(Error('读取失败')));
 assert.ok(text(reader).includes('读取失败'));
 await act(async()=>reader.root.findAllByType('button').find(node=>node.children.includes('重试')).props.onClick());
 await act(async()=>manifests[2].resolve(summary('本次工作方式正文')));
 await act(async()=>reader.root.findByProps({className:'run-context-trigger'}).props.onClick({currentTarget:{}}));
 assert.ok(text(reader).includes('本次工作方式正文'));
 assert.ok(!text(reader).includes('正在读取'));
 await act(async()=>toggle());
 await act(async()=>toggle());
 assert.equal(manifests.length,3);
 assert.ok(text(reader).includes('本次工作方式正文'));
 await act(async()=>reader.unmount());
}
async function main(){
 let probe,r;
 await act(async()=>{probe=create(React.createElement(Probe))}); assert.equal(mode.enabled,false);
 await act(async()=>setDeveloperMode(true)); assert.equal(mode.enabled,true);assert.equal(storage.get('rayagent:developer-mode'),'true');
 const {Workbench}=load('components/workbench/workbench.tsx');
 const props={focus:call,files:[],canFollowLatest:false,onFollowLatest(){}};
 await act(async()=>{r=create(React.createElement(Workbench,props))});
 assert.ok(text(r).includes('private-command'));
 assert.ok(text(r).includes('shell-session'));
 await act(async()=>setDeveloperMode(false));
 assert.ok(!text(r).includes('private-command'));
 assert.ok(!text(r).includes('shell-session'));
 assert.ok(text(r).includes('技术计数'));
 await act(async()=>setDeveloperMode(true));
 assert.ok(text(r).includes('private-command'));
 assert.ok(text(r).includes('shell-session'));
 await act(async()=>r.unmount());
 await act(async()=>setDeveloperMode(false));
 const backCalls = [];
 const wsCall = {...call, family: 'file', verb: '读取文件', name: 'read_file', target: '/tmp/ws/docs/note.md', raw: {args: {filepath: '/tmp/ws/docs/note.md'}, content: 'body'}};
 await act(async()=>{r=create(React.createElement(Workbench,{...props,focus:wsCall,workspaceRootPath:'/tmp/ws',onBack:()=>backCalls.push('back')}))});
 assert.ok(text(r).includes('docs/note.md'), '工作区路径裁剪为相对路径');
 await act(async()=>r.root.findAllByType('div').find(node=>node.props.label==='返回').props.onClick());
 assert.deepEqual(backCalls,['back'],'支持 < 图标返回');
 await act(async()=>r.unmount());
 await act(async()=>{r=create(React.createElement(Workbench,{...props,focus:null}))});
 assert.ok(text(r).includes('点击对话中的文件、预览、引用或步骤在此查看。'));
 await act(async()=>r.unmount());
 storage.set('rayagent:developer-mode','false'); const event=new Event('storage');event.key='rayagent:developer-mode';
 await act(async()=>window.dispatchEvent(event)); assert.equal(mode.enabled,false);
 writeBlocked=true;await act(async()=>setDeveloperMode(true));assert.equal(mode.enabled,true);writeBlocked=false;
 await act(async()=>setDeveloperMode(false));await act(async()=>probe.unmount());
 await act(async()=>{probe=create(React.createElement(Probe))});assert.equal(mode.enabled,false);
 const {ToolCard}=load('components/run/tool-card.tsx');
 await act(async()=>{r=create(React.createElement(ToolCard,{call:{...call,status:'failed',result:{error:'写入失败，请重试'}},defaultExpanded:true}))});
 assert.ok(text(r).includes('写入失败，请重试'));assert.ok(!text(r).includes('private-command'));assert.ok(!text(r).includes('private-call-id'));await act(async()=>r.unmount());
 const browser={...call,family:'browser',verb:'打开网页',target:'https://example.com',status:'succeeded',raw:{args:{url:'https://example.com'},content:{content:'页面正文'}}};
 await act(async()=>{r=create(React.createElement(ToolCard,{call:browser}))}); assert.equal(r.root.findAllByType('a').length,1);await act(async()=>r.unmount());
 const mcp={...call,family:'mcp',status:'succeeded',raw:{args:{},content:{outcome:{data:{text:'业务结果 42'}}}}};
 await act(async()=>{r=create(React.createElement(ToolCard,{call:mcp,defaultExpanded:true}))});assert.ok(text(r).includes('业务结果 42'));assert.ok(!text(r).includes('private-call-id'));await act(async()=>r.unmount());await act(async()=>probe.unmount());
 await checkReferences();
 console.log('PASS: 开发者模式、工作台权限、业务结果与参考清单的重试和迟到响应。');
}
main().catch(error=>{console.error(error);process.exitCode=1});
