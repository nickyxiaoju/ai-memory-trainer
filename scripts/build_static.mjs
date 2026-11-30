import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outAt = process.argv.indexOf('--out');
const dist = resolve(root, outAt >= 0 ? process.argv[outAt + 1] : 'dist');
const source = join(root, 'reader', 'src');
const publicDir = join(root, 'reader', 'public');

// 原型独立输出到 dist，不允许清理或混入主站的发布目录。
if (dist !== join(root, 'dist')) throw new Error('阅读原型只支持输出到 dist');
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'src'), { recursive: true });

const rewrite = code => code
  .replace(/(\bfrom\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3')
  .replace(/(\bimport\s*['"])(\.{1,2}\/[^'"]+)\.ts(['"])/g, '$1$2.js$3');

// 原型示例可在任意子目录单独预览；仅改写静态资源，保留开发服务的 /api/ 路由。
const ASSET_PATHS = [
  ["'/processes.pdf'", "'./processes.pdf'"],
  ['src="/processes-', 'src="./processes-'],
  ['src="/folio.svg"', 'src="./folio.svg"'],
  ['href="/Noto-OFL.txt"', 'href="./Noto-OFL.txt"'],
];
const toRelative = code => ASSET_PATHS.reduce((acc, [from, to]) => acc.split(from).join(to), code);
const LEFTOVER = /["'`]\/(?:processes|folio\.svg|Noto-OFL|src\/|shared\.js)/;

const modules = (await readdir(source)).filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts') && name !== 'types.ts');
for (const name of modules) {
  const code = stripTypeScriptTypes(await readFile(join(source, name), 'utf8'))
    .replace(/^\/\/\/\s*<reference[^\n]*\n?/gm, '');
  const js = toRelative(rewrite(code));
  if (/['"]\.{1,2}\/[^'"]+\.ts['"]/.test(js)) throw new Error(`Unresolved .ts import in ${name}`);
  if (/from ['"]\.\/types\.js['"]/.test(js)) throw new Error(`Type-only module left a runtime import in ${name}`);
  if (LEFTOVER.test(js)) throw new Error(`${name} 里还有没被改写的站点根资源路径，静态版会 404。`);
  await writeFile(join(dist, 'src', name.replace(/\.ts$/, '.js')), js);
}

for (const name of ['style.css', 'library.css']) await copyFile(join(source, name), join(dist, 'src', name));
for (const name of ['folio.svg', 'processes.pdf', 'processes-1.png', 'processes-2.png', 'processes-3.png', 'Noto-OFL.txt']) {
  await copyFile(join(publicDir, name), join(dist, name));
}
await copyFile(join(root, 'web', 'js', 'shared.js'), join(dist, 'shared.js'));

let html = await readFile(join(root, 'reader', 'index.html'), 'utf8');
const sharedTag = '<script src="/shared.js"></script>';
if (!html.includes(sharedTag) || !html.includes('src="/src/main.ts"')) {
  throw new Error('Reader HTML entry changed; update the static build.');
}
html = html
  .replace(sharedTag, '<script>window.FOLIO_STATIC = true;</script>' + '<script src="./shared.js"></script>')
  .replace('src="/src/main.ts"', 'src="./src/main.js"')
  .replace('href="/folio.svg"', 'href="./folio.svg"')
  .replace('href="/src/style.css"', 'href="./src/style.css"');
if (/["'`]\/(?:src\/|folio\.svg|shared\.js)/.test(html)) throw new Error('静态版 index.html 还留着站点根绝对路径。');
await writeFile(join(dist, 'index.html'), html);

for (const name of ['index.html', 'src/main.js', 'src/style.css', 'src/library.css', 'shared.js', 'processes-1.png', 'processes-2.png', 'processes-3.png', 'folio.svg', 'Noto-OFL.txt']) {
  const info = await stat(join(dist, name));
  if (!info.isFile() || !info.size) throw new Error(`Missing static asset: ${name}`);
}
console.log(`页间 Folio 静态示例已生成：${dist}`);
console.log(`模块 ${modules.length} 个；仅内置讲义，导入仍走本机完整版。`);
