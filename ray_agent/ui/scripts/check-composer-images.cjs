/* eslint-disable @typescript-eslint/no-require-imports */
// 实际输入组件、剪贴板提取与草稿模块；上传、模型目录和基础 UI 为受控替身。
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const React = require('react'), {create, act} = require('react-test-renderer');
const ts = require('typescript'), root = path.resolve(__dirname, '..'), cache = new Map();
global.IS_REACT_ACT_ENVIRONMENT = true;
const values = new Map(), listeners = new Map(), messages = [];
global.sessionStorage = {getItem:k=>values.get(k) ?? null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
global.localStorage = {getItem:()=>null};
global.CustomEvent = class {constructor(type, options){this.type=type;this.detail=options.detail}};
global.window = {
  addEventListener:(type, fn)=>{if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(fn)},
  removeEventListener:(type, fn)=>listeners.get(type)?.delete(fn),
  dispatchEvent:event=>listeners.get(event.type)?.forEach(fn=>fn(event)),
};
const fileApi = {}, projectApi = {};
function ModelPicker() {return null}
const ui = new Proxy({}, {get:(_,name)=>props=>React.createElement(name==='Button'?'button':'div',{...props,'data-component':name},props.children)});
function load(relative) {
  const filename = path.join(root, relative);
  if(cache.has(filename))return cache.get(filename).exports;
  const m={exports:{}};cache.set(filename,m);
  const code=ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  new Function('require','module','exports',code)(name=>{
    if(name.endsWith('.css'))return {};
    if(name==='react')return React;
    if(name==='react/jsx-runtime')return require(name);
    if(name==='@/components/ui/icons')return new Proxy({}, {get:()=>()=>null});
    if(name==='sonner')return {toast:new Proxy({}, {get:()=>message=>messages.push(message)})};
    if(name==='@/lib/navigation')return {useRouter:()=>({push(){}})};
    if(name==='@/hooks/use-usage-preferences')return {useUsagePreferences:()=>({value:{voice:'off'}})};
    if(name==='@/hooks/use-developer-mode')return {useDeveloperMode:()=>({visibility:{canShowCommand:()=>true}})};
    if(name==='@/components/model-picker')return {ModelPicker};
    if(name==='@/components/preview/attachment-thumbnail')return {AttachmentThumbnail:()=>null};
    if(name==='@/components/preview/file-preview-dialog')return {FilePreviewDialog:()=>null};
    if(name==='@/components/input-command-menu')return {PlusCommandMenu:()=>null,SlashCommandList:()=>null};
    if(name==='@/components/markdown-content')return {MarkdownContent:()=>null};
    if(name.startsWith('@/components/ui/'))return ui;
    if(name==='@/lib/utils')return {cn:(...x)=>x.filter(Boolean).join(' '),formatFileSize:n=>String(n)};
    if(name==='@/lib/api/skills')return {SKILLS_CHANGED:'skills-changed',skillsApi:{list:async()=>[{id:'example',name:'example',version:'a'.repeat(64),description:'适用方法',enabled:true}]}};
    if(name==='@/lib/api/file')return {fileApi};
    if(name==='@/lib/api/project')return {projectApi};
    if(name.startsWith('@/')){
      const base=path.join(root,'src',name.slice(2));
      const found=['','.tsx','.ts','/index.tsx','/index.ts'].map(ext=>base+ext).find(candidate=>fs.existsSync(candidate));
      return load(path.relative(root,found));
    }
    if(name.startsWith('.')){
      const base=path.resolve(path.dirname(filename),name);
      const found=['','.tsx','.ts','/index.tsx','/index.ts'].map(ext=>base+ext).find(candidate=>fs.existsSync(candidate));
      return load(path.relative(root,found));
    }
    return require(name);
  },m,m.exports);
  return m.exports;
}
const {ChatInput}=load('src/components/chat-input.tsx');
const {clipboardImages}=load('src/lib/composer-images.ts');
const {readDraft,writeDraft,checkAcceptance}=load('src/lib/drafts.ts');
const {errorFromBody}=load('src/lib/api/fetch.ts');
const image=new File(['pixels'],'screenshot.png',{type:'image/png'});
const clipboard=(files,text='')=>({items:files.map(file=>({kind:'file',type:file.type,getAsFile:()=>file})),files,getData:type=>type==='text/plain'?text:''});
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve}};
const fileInfo=(file,id='f')=>({id,filename:file.name,extension:'.png',size:file.size,mime_type:file.type});
async function main(){
  assert.equal(clipboardImages(clipboard([image])).length,1);
  assert.equal(clipboardImages(clipboard([new File(['x'],'no-extension',{type:'image/png'})]))[0].name.endsWith('.png'),true);
  assert.deepEqual(clipboardImages(clipboard([new File(['text'],'note.txt',{type:'text/plain'})])),[]);
  assert.equal(clipboardImages({items:[],files:[image]}).length,1);
  const ref=React.createRef();let component;
  const sent=[];
  const props={ref,draftScope:'origin',onSend:async(...args)=>sent.push(args)};
  await act(async()=>{component=create(React.createElement(ChatInput,props))});
  const textarea=()=>component.root.findByType('textarea');
  await act(async()=>textarea().props.onChange({target:{value:'图片任务草稿',selectionStart:6}}));
  let prevented=0, uploads=0;
  fileApi.uploadFile=async({file})=>{uploads++;return fileInfo(file)};
  await act(async()=>textarea().props.onPaste({clipboardData:clipboard([image],'附加文字'),preventDefault(){prevented++}}));
  assert.equal(prevented,0);assert.equal(uploads,1);assert.equal(ref.current.getFiles().length,1);
  await act(async()=>textarea().props.onPaste({clipboardData:clipboard([], '纯文本'),preventDefault(){prevented++}}));
  assert.equal(uploads,1);assert.equal(prevented,0);
  await act(async()=>component.root.findByProps({'aria-label':'发送'}).props.onClick());
  assert.equal(sent[0][2].image_mode,'auto');assert.equal(sent[0][1][0].id,'f');
  assert.equal(ref.current.getInputValue(),'');assert.equal(ref.current.getFiles().length,0);
  console.log('PASS: 单次图片不重复提取、文件名补全、混合/纯文本粘贴、发送像素模式与清空');

  const pending=deferred();fileApi.uploadFile=()=>pending.promise;
  await act(async()=>textarea().props.onPaste({clipboardData:clipboard([image]),preventDefault(){prevented++}}));
  assert.equal(component.root.findByProps({'aria-label':'发送'}).props.disabled,true);
  await act(async()=>component.update(React.createElement(ChatInput,{...props,draftScope:'next'})));
  await act(async()=>pending.resolve(fileInfo(image,'late')));
  assert.equal(ref.current.getFiles().length,0);
  assert.equal(readDraft('next').files.length,0);
  assert.equal(readDraft('origin').files[0].id,'late');
  console.log('PASS: 上传中禁发，迟到结果只返回发起草稿，不污染当前页面');

  fileApi.uploadFile=async({file})=>{if(file.name==='bad.png')throw Error('controlled failure');return fileInfo(file,'success')};
  await act(async()=>textarea().props.onPaste({clipboardData:clipboard([image,new File(['bad'],'bad.png',{type:'image/png'})]),preventDefault(){}}));
  assert.deepEqual(ref.current.getFiles().map(file=>file.id),['success']);
  assert.ok(messages.some(message=>message.includes('bad.png')));
  await act(async()=>component.unmount());
  await act(async()=>{component=create(React.createElement(ChatInput,{...props,draftScope:'nonvisual'}))});
  await act(async()=>textarea().props.onChange({target:{value:'作为文件处理',selectionStart:6}}));
  await act(async()=>textarea().props.onPaste({clipboardData:clipboard([image]),preventDefault(){}}));
  assert.equal(component.root.findByProps({'aria-label':'发送'}).props.disabled,false);
  assert.equal(component.root.findAllByProps({'data-component':'ItemTitle'}).length,0);
  assert.ok(component.root.findAllByType('button').some(node=>node.props['aria-label']===`预览 ${image.name}`));
  assert.ok(component.root.findAllByType('button').some(node=>node.props['aria-label']===`移除 ${image.name}`));
  assert.ok(!JSON.stringify(component.toJSON()).includes('模型视觉能力'));
  assert.equal(readDraft('nonvisual').imageMode,'auto');
  await act(async()=>component.root.findByProps({'aria-label':'发送'}).props.onClick());
  assert.equal(sent.at(-1)[2].image_mode,'auto');
  const detail={last_seq:2,runs:[{run_id:'r',mode:'normal'}],events:[{event:'message',data:{seq:2,run_id:'r',role:'user',message:'same',attachments:[],image_mode:'files'}}]};
  assert.equal(checkAcceptance(detail,{message:'same',attachments:[],mode:'normal',image_mode:'auto',afterSeq:1}).kind,'absent');
  assert.equal(checkAcceptance(detail,{message:'same',attachments:[],mode:'normal',image_mode:'files',afterSeq:1}).kind,'accepted');
  await act(async()=>component.unmount());
  console.log('PASS: 部分上传失败、缩略图与预览/移除入口、不依赖模型目录发送、旧模式受理核对');

  writeDraft('restored', {text:'继续处理附件', files:[fileInfo(image, 'missing')]});
  fileApi.checkContent=async()=>{throw errorFromBody(410, null)};
  await act(async()=>{component=create(React.createElement(ChatInput,{...props,draftScope:'restored'}))});
  assert.ok(JSON.stringify(component.toJSON()).includes('已失效，请移除后重新添加'));
  assert.equal(component.root.findByProps({'aria-label':'发送'}).props.disabled,true);
  await act(async()=>component.root.findAllByType('button').find(node=>node.props['aria-label']===`移除 ${image.name}`).props.onClick());
  assert.equal(component.root.findByProps({'aria-label':'发送'}).props.disabled,false);
  await act(async()=>component.unmount());

  await act(async()=>{component=create(React.createElement(ChatInput,{...props,draftScope:'image-limit'}))});
  fileApi.uploadFile=async({file})=>fileInfo(file,crypto.randomUUID());
  await act(async()=>textarea().props.onChange({target:{value:'查看三张图片',selectionStart:6}}));
  await act(async()=>textarea().props.onPaste({clipboardData:clipboard([image,image,image]),preventDefault(){}}));
  assert.equal(ref.current.getFiles().length,3);
  assert.equal(component.root.findByProps({'aria-label':'发送'}).props.disabled,false);
  await act(async()=>component.unmount());
  console.log('PASS: 多图按原附件发送，像素预算交由后端处理');
  await act(async()=>{component=create(React.createElement(ChatInput,{...props,draftScope:'skill-input'}))});
  await act(async()=>textarea().props.onChange({target:{value:'/example 按照方法处理',selectionStart:17}}));
  await act(async()=>component.root.findByProps({'aria-label':'发送'}).props.onClick());
  assert.equal(sent.at(-1)[0],'按照方法处理');
  assert.deepEqual(sent.at(-1)[2].skill,{id:'example',name:'example',version:'a'.repeat(64)});
  assert.equal(component.root.findAllByProps({'aria-label':'预览 example'}).length,0);
  const withSkill={...detail,events:[{event:'message',data:{...detail.events[0].data,image_mode:'auto',skill:{id:'example',version:'a'.repeat(64)}}}]};
  const pendingSkill={message:'same',attachments:[],mode:'normal',afterSeq:1,skill:{id:'example',version:'b'.repeat(64)}};
  assert.equal(checkAcceptance(withSkill,pendingSkill).kind,'absent');
  assert.equal(checkAcceptance(withSkill,{...pendingSkill,skill:{id:'example',version:'a'.repeat(64)}}).kind,'accepted');
  assert.equal(checkAcceptance(withSkill,{...pendingSkill,skill:undefined}).kind,'absent');
  await act(async()=>textarea().props.onChange({target:{value:'/example',selectionStart:8}}));
  const sentBefore=sent.length;
  await act(async()=>component.root.findByProps({'aria-label':'发送'}).props.onClick());
  assert.equal(sent.length,sentBefore);
  assert.equal(readDraft('skill-input').skill.id,'example');
  await act(async()=>component.unmount());
  await act(async()=>{component=create(React.createElement(ChatInput,{...props,draftScope:'skill-input'}))});
  assert.equal(component.root.findAllByType('button').filter(n=>n.props['aria-label']==='预览 example').length,1);
  await act(async()=>component.unmount());
  await act(async()=>{component=create(React.createElement(ChatInput,{...props,draftScope:'slash-close'}))});
  await act(async()=>textarea().props.onChange({target:{value:'/example',selectionStart:8}}));
  assert.equal(textarea().props.role,'combobox');
  const popup=component.root.findAllByProps({'data-component':'Popover'}).find(n=>n.props.open===true);
  await act(async()=>popup.props.onOpenChange(false));
  await act(async()=>textarea().props.onKeyUp({nativeEvent:{isComposing:false},currentTarget:{value:'/example',selectionStart:8}}));
  assert.notEqual(textarea().props.role,'combobox','弹层关闭后松键不能重开同一片段');
  await act(async()=>textarea().props.onChange({target:{value:'/exampl',selectionStart:7}}));
  assert.equal(textarea().props.role,'combobox','修改查询后可重新打开');
  await act(async()=>textarea().props.onKeyDown({key:'Escape',nativeEvent:{isComposing:false},preventDefault(){},stopPropagation(){}}));
  await act(async()=>textarea().props.onKeyUp({nativeEvent:{isComposing:false},currentTarget:{value:'/exampl',selectionStart:7}}));
  assert.notEqual(textarea().props.role,'combobox');assert.equal(ref.current.getInputValue(),'/exampl');
  await act(async()=>component.unmount());
  console.log('PASS: Skill 快捷输入、完整结构化版本、无正文保留草稿、选择恢复、相同文字不同 Skill 受理隔离');

  // 中文输入法（含 macOS WKWebView 先 compositionend 再 keydown 的顺序）：确认字母上屏的回车不发送，再按回车才发送
  await act(async()=>{component=create(React.createElement(ChatInput,{...props,draftScope:'ime-enter'}))});
  const enterEvent=(overrides={})=>({key:'Enter',shiftKey:false,altKey:false,repeat:false,nativeEvent:{isComposing:false,keyCode:13,...overrides},currentTarget:{value:ref.current.getInputValue(),selectionStart:ref.current.getInputValue().length,selectionEnd:ref.current.getInputValue().length},preventDefault(){},stopPropagation(){}});
  let beforeIme=sent.length;
  await act(async()=>textarea().props.onCompositionStart());
  await act(async()=>textarea().props.onChange({target:{value:'rag',selectionStart:3}}));
  await act(async()=>textarea().props.onCompositionEnd({currentTarget:{value:'rag',selectionStart:3}}));
  await act(async()=>textarea().props.onKeyDown(enterEvent({keyCode:229})));
  assert.equal(sent.length,beforeIme,'WKWebView 确认上屏（keyCode=229）不发送');
  await act(async()=>textarea().props.onCompositionStart());
  await act(async()=>textarea().props.onCompositionEnd({currentTarget:{value:'rag',selectionStart:3}}));
  await act(async()=>textarea().props.onKeyDown(enterEvent({keyCode:13})));
  assert.equal(sent.length,beforeIme,'WKWebView 第三方输入法（compositionend 后紧跟 Enter）不发送');
  await act(async()=>textarea().props.onKeyDown(enterEvent({keyCode:13})));
  assert.equal(sent.length,beforeIme+1,'紧接着再次按 Enter 正常发送');
  assert.equal(sent.at(-1)[0],'rag');
  // Chromium 顺序（keydown 在 compositionend 之前）：确认后立即再按 Enter 应发送
  beforeIme=sent.length;
  await act(async()=>textarea().props.onCompositionStart());
  await act(async()=>textarea().props.onChange({target:{value:'你好',selectionStart:2}}));
  await act(async()=>textarea().props.onKeyDown(enterEvent({isComposing:true,keyCode:229})));
  await act(async()=>textarea().props.onCompositionEnd({currentTarget:{value:'你好',selectionStart:2}}));
  assert.equal(sent.length,beforeIme,'Chromium 组合态回车不发送');
  await act(async()=>textarea().props.onKeyDown(enterEvent({keyCode:13})));
  assert.equal(sent.length,beforeIme+1,'Chromium 组合结束后按 Enter 正常发送');
  // 空格选词后紧跟 Enter 正常发送
  beforeIme=sent.length;
  await act(async()=>textarea().props.onCompositionStart());
  await act(async()=>textarea().props.onChange({target:{value:'测试',selectionStart:2}}));
  await act(async()=>textarea().props.onCompositionEnd({currentTarget:{value:'测试',selectionStart:2}}));
  await act(async()=>textarea().props.onKeyDown({...enterEvent({keyCode:32}),key:' '}));
  await act(async()=>textarea().props.onKeyDown(enterEvent({keyCode:13})));
  assert.equal(sent.length,beforeIme+1,'空格选词后立即按 Enter 正常发送');
  await act(async()=>component.unmount());
  console.log('PASS: 中文输入法组合态回车（WKWebView/Chromium/空格选词）不误发送且二次回车正常发送');
}
main().catch(error=>{console.error(error);process.exitCode=1});
