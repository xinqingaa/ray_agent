/* eslint-disable @typescript-eslint/no-require-imports */
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),ts=require(root+'/node_modules/typescript');
const code=ts.transpileModule(fs.readFileSync(root+'/src/components/run/file-icon.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const out={};
new Function('require','exports',code)(name=>{
 if(name==='@/components/ui/icons')return new Proxy({},{get:()=>function Icon(){return null}});
 if(name==='react/jsx-runtime')return require(name);
 throw Error(name);
},out);
const {previewBodyKind,previewUnavailableReason}=out;
assert.equal(previewBodyKind('.md'),'markdown');
assert.equal(previewBodyKind('mdx'),'markdown');
assert.equal(previewBodyKind('.markdown'),'markdown');
assert.equal(previewBodyKind('.txt'),'text');
assert.equal(previewBodyKind('.json'),'text');
assert.equal(previewBodyKind('.png'),'image');
assert.equal(previewBodyKind('.pdf'),'pdf');
assert.equal(previewBodyKind('.zip'),'unavailable');
assert.equal(previewUnavailableReason('.md',100),null);
assert.equal(previewUnavailableReason('.mdx',100),null);
assert.ok(previewUnavailableReason('.zip',100));
console.log('PASS: markdown extensions use the markdown preview branch');

(async () => {
  const React = require('react');
  const {renderToStaticMarkup} = require('react-dom/server');
  const ReactMarkdown = (await import('react-markdown')).default;
  const remarkGfm = (await import('remark-gfm')).default;
  const cjkCode = ts.transpileModule(fs.readFileSync(root + '/src/lib/markdown-cjk.ts', 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022},
  }).outputText;
  const cjkMod = {exports: {}};
  new Function('exports', 'module', cjkCode)(cjkMod.exports, cjkMod);
  const {remarkCjkStrong} = cjkMod.exports;

  const renderMd = (md) => renderToStaticMarkup(
    React.createElement(ReactMarkdown, {remarkPlugins: [remarkGfm, remarkCjkStrong]}, md),
  );

  assert.equal(renderMd('**第一题：**请挑一个'), '<p><strong>第一题：</strong>请挑一个</p>');
  assert.equal(renderMd('**最关键风险：**仅凭第 1 页'), '<p><strong>最关键风险：</strong>仅凭第 1 页</p>');
  assert.equal(
    renderMd('损耗，**没被复盘的失败只是损耗，被复盘的失败才是学费。**所以'),
    '<p>损耗，<strong>没被复盘的失败只是损耗，被复盘的失败才是学费。</strong>所以</p>',
  );
  assert.equal(renderMd('完成**「核心指标」**后继续'), '<p>完成<strong>「核心指标」</strong>后继续</p>');
  assert.equal(renderMd('**请看 [a.md](a.md)：**内容'), '<p><strong>请看 <a href="a.md">a.md</a>：</strong>内容</p>');
  assert.equal(renderMd('*「斜体」*后'), '<p><em>「斜体」</em>后</p>');
  assert.equal(renderMd('~~「删除」~~后'), '<p><del>「删除」</del>后</p>');
  assert.equal(renderMd('***「粗斜」***后'), '<p><strong><em>「粗斜」</em></strong>后</p>');
  assert.equal(renderMd('2 ** 3 和 **未闭合'), '<p>2 ** 3 和 **未闭合</p>');
  assert.equal(renderMd('`**代码内**请勿动`'), '<p><code>**代码内**请勿动</code></p>');
  assert.equal(renderMd('a * b * c'), '<p>a * b * c</p>');
  console.log('PASS: CJK punctuation adjacent bold/italic/strike renders cleanly');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
