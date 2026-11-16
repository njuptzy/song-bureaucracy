import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse, babelParse, walkIdentifiers, extractIdentifiers } from 'vue/compiler-sfc';

const root = new URL('../../src/', import.meta.url);
function files(dir) {
 return fs.readdirSync(dir, {withFileTypes:true}).flatMap(entry => {
  const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
  return entry.isDirectory() ? files(path) : entry.name.endsWith('.js') ? [path] : [];
 });
}
const folders = ['app', 'state', 'domain', 'layout', 'stage', 'design', 'views', 'panels', 'text', 'workers', 'institution_evolution'];
const modules = [...folders.flatMap(folder => files(new URL(folder+'/', root))),
 new URL('components/BureaucracyCanvas.vue', root), new URL('App.vue', root)];
function source(path) {
 const text = fs.readFileSync(path, 'utf8');
 return path.pathname.endsWith('.vue') ? parse(text).descriptor.scriptSetup.content : text;
}
const globals = new Set([...Object.getOwnPropertyNames(globalThis),
 'window','document','navigator','requestAnimationFrame','cancelAnimationFrame','ResizeObserver',
 'getComputedStyle','FontFace','Image','MouseEvent','CustomEvent','Worker','DOMParser','XMLSerializer',
 'DOMMatrix','DOMPoint','__APP_BUILD_ID__','HTMLElement','Element','self','MutationObserver','CSS','defineProps','defineEmits','defineExpose']);

test('extracted modules explicitly import or receive every non-browser dependency', () => {
 const missing = [];
 for (const path of modules) {
  const ast = babelParse(source(path), {sourceType:'module'});
  const declared = new Set();
  for (let node of ast.program.body) {
   if (node.type === 'ExportNamedDeclaration') node = node.declaration;
   if (!node) continue;
   if (node.type === 'ImportDeclaration') for (const spec of node.specifiers) declared.add(spec.local.name);
   if (['FunctionDeclaration','ClassDeclaration'].includes(node.type)) declared.add(node.id.name);
   if (node.type === 'VariableDeclaration') for (const item of node.declarations)
    for (const id of extractIdentifiers(item.id)) declared.add(id.name);
  }
  walkIdentifiers(ast.program, id => {
   if (!declared.has(id.name) && !globals.has(id.name)) missing.push(`${path.pathname}: ${id.name}`);
  });
 }
 assert.deepEqual(missing, []);
});

test('institution_evolution modules avoid globalThis state injection and bare side-effect imports', () => {
 for (const path of files(new URL('institution_evolution/', root))) {
  const text = fs.readFileSync(path, 'utf8');
  assert.equal(/Object\.(?:defineProperties|defineProperty|assign)\(\s*globalThis\b/.test(text), false,
   `${path.pathname} must not inject implicit properties onto globalThis`);
  const ast = babelParse(text, {sourceType:'module'});
  for (const node of ast.program.body) {
   if (node.type === 'ImportDeclaration') {
    assert.ok(node.specifiers.length > 0, `${path.pathname} must not use bare side-effect import "${node.source.value}"`);
   }
  }
 }
});

test('domain and layout modules do not read browser geometry or mutate UI/storage', () => {
 const forbidden = new Set(['window', 'document', 'localStorage', 'getComputedStyle', 'ResizeObserver']);
 for (const folder of ['domain','layout']) for (const path of files(new URL(folder+'/',root))) {
  const ast = babelParse(fs.readFileSync(path,'utf8'), {sourceType:'module'});
  walkIdentifiers(ast.program, id => assert.ok(!forbidden.has(id.name), `${path.pathname}: ${id.name}`));
 }
});
