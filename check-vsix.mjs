// 验证新打出的 0.0.3 vsix 内容：产物必须与源码一致，且不含 0.0.2 的递归 bug
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

let failures = 0;
function check(name, cond, detail) {
  if (!cond) failures++;
  console.log((cond ? 'PASS' : 'FAIL').padEnd(5), name, detail || '');
}

const vsix = 'E:/GitHub/facesworld-editor/facesworld-editor-0.0.3.vsix';
check('0.0.3 vsix 存在', fs.existsSync(vsix));

// 解包（vsix 就是 zip）
const tmp = path.join(os.tmpdir(), 'vsix-003-' + Date.now());
fs.mkdirSync(tmp, { recursive: true });
const zipCopy = path.join(tmp, 'pkg.zip');
fs.copyFileSync(vsix, zipCopy);

execFileSync(
  'powershell',
  ['-NoProfile', '-Command', `Expand-Archive -Path '${zipCopy}' -DestinationPath '${tmp}' -Force`],
  { stdio: 'pipe' },
);

const extDir = path.join(tmp, 'extension');
check('解包成功', fs.existsSync(path.join(extDir, 'out/extension.js')));

const shipped = fs.readFileSync(path.join(extDir, 'out/extension.js'), 'utf8');
const local = fs.readFileSync('E:/GitHub/facesworld-editor/out/extension.js', 'utf8');

check('产物与本地编译结果一致', shipped === local, '打包的是最新产物');

// 0.0.2 的递归 bug 必须不存在
const defStart = shipped.split('\n').findIndex((l) => /async function apiFetch/.test(l));
const lines = shipped.split('\n');
let defEnd = defStart + 1;
for (let i = defStart + 1; i < lines.length; i++) {
  if (/^\}/.test(lines[i])) {
    defEnd = i;
    break;
  }
}
const body = lines.slice(defStart, defEnd + 1).join('\n');
check('apiFetch 不调用自己', (body.match(/await apiFetch\s*\(/g) || []).length === 0);
check('apiFetch 用 fetch', (body.match(/await fetch\s*\(/g) || []).length >= 1);

// 契约字段
check('isFragment 用 hasStyleBoundary', /hasStyleBoundary/.test(shipped));
check('历史读 revisions', /data\.revisions/.test(shipped));
check(
  '代码里不再读 show_frame 开关',
  !/userPreferences\.show_frame\s*[=!]/.test(
    shipped.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'),
  ),
);

// manifest
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8'));
check('版本号是 0.0.3', manifest.version === '0.0.3', manifest.version);
check('snippets 已注册', Array.isArray(manifest.contributes.snippets));
check('命令数 8', manifest.contributes.commands.length === 8);
check('main 指向 out/extension.js', manifest.main === './out/extension.js');

// snippets 文件真的在包里
check(
  'snippets 文件被打进包',
  fs.existsSync(path.join(extDir, 'snippets/facesworld.code-snippets')),
);

// 清理
fs.rmSync(tmp, { recursive: true, force: true });

console.log('\n' + (failures === 0 ? '全部通过' : '失败 ' + failures + ' 项'));
process.exitCode = failures === 0 ? 0 : 1;
