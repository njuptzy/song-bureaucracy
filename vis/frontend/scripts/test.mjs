/**
 * 前端测试收集与执行入口：递归发现 `tests` 目录下的 `*.test.mjs` 并使用 Node 内置测试运行器执行。
 */
import { readdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const cwd = fileURLToPath(new URL('..', import.meta.url));
/**
 * 递归收集指定相对目录下的全部 `.test.mjs` 测试文件路径。
 * @param {string} root 相对于前端项目根目录的子目录路径
 * @returns {Promise<string[]>} 相对测试文件路径列表
 */
async function collect(root) {
 const entries = await readdir(join(cwd, root), { withFileTypes: true });
 return (await Promise.all(entries.map(entry => entry.isDirectory()
   ? collect(join(root, entry.name)) : entry.name.endsWith('.test.mjs') ? [join(root, entry.name)] : []))).flat();
}
const tests = (await collect('tests')).sort();
const child = spawn(process.execPath, ['--test', ...tests], { cwd, stdio: 'inherit' });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
