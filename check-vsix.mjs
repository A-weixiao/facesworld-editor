// 验证打出的 vsix 内容：产物必须与**源码重新编译的结果**一致
//
// ── 为什么不能用现在的写法 ───────────────────────────────────
//
// 0.0.3 那次发布的教训：脚本比的是「vsix 里的 extension.js」与
// 「本地 out/extension.js」，而两者都是同一份过期产物 —— 比较结果当然一致，
// 但源码里三个 P0 修复一个都没进包。
//
//   check-build  守的是「out/ 比 src/ 新」 → 它是红的，正确
//   check-vsix   守的是「vsix 与 out/ 一致」→ 它是绿的，**因为它比错了对象**
//
// 一个会报绿的守卫在替你看守一个检查不了的对象，比没有守卫更危险：它让人放心。
//
// ── 现在的写法 ───────────────────────────────────────────────
//
// 把源码**现场编译到临时目录**，再拿那份全新的输出与 vsix 比对。
// 这样「vsix 是不是由当前源码构建的」被直接回答，不依赖任何 mtime。
//
// 比对做了归一化：TypeScript 的输出理论上稳定，但换行符会随平台变，
// 所以统一成 \n 再比；除此之外逐字节比对。
//
// 跑法：node check-vsix.mjs [版本号]
//   版本号省略时用 package.json 的 version。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let failures = 0;
function check(name, cond, detail) {
  if (!cond) failures++;
  console.log((cond ? 'PASS' : 'FAIL').padEnd(5), name, detail || '');
}

const manifestLocal = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
const version = process.argv[2] || manifestLocal.version;
const vsix = path.join(__dirname, `facesworld-editor-${version}.vsix`);

check(`${version} vsix 存在`, fs.existsSync(vsix), vsix);
if (!fs.existsSync(vsix)) {
  console.log('\n失败 1 项（没有 vsix 就没法比对，后续检查跳过）');
  process.exit(1);
}

// ============================================================
// 1. 解包 vsix
// ============================================================

const tmp = path.join(os.tmpdir(), 'vsix-' + version + '-' + Date.now());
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
if (!fs.existsSync(path.join(extDir, 'out/extension.js'))) {
  console.log('\n失败（解包不完整，后续检查跳过）');
  process.exit(1);
}

// ============================================================
// 2. 核弹级检查：现场编译源码，和包里的产物逐字节比
// ============================================================
//
// 这一步才是「守卫生效」的关键。它同时覆盖两件事：
//   · vsix 是由当前源码构建的（不是过期产物）
//   · 打包时没有遗漏 / 用错目录

const freshOut = path.join(tmp, 'fresh-out');
let compiled = true;
try {
  execFileSync(
    process.execPath,
    [path.join(__dirname, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', '.', '--outDir', freshOut],
    { stdio: 'pipe', cwd: __dirname },
  );
} catch (e) {
  compiled = false;
  check('现场编译源码', false, String((e && e.stdout) || e).slice(0, 300));
}

const norm = (s) => s.replace(/\r\n/g, '\n');

if (compiled) {
  check('现场编译源码', true, 'tsc → 临时目录');

  for (const rel of ['extension.js', 'components.js']) {
    const fresh = path.join(freshOut, rel);
    if (!fs.existsSync(fresh)) {
      check(`${rel} 被源码编译出来`, false, '编译产物里没有它');
      continue;
    }
    const shipped = fs.readFileSync(path.join(extDir, 'out', rel), 'utf8');
    const rebuilt = fs.readFileSync(fresh, 'utf8');
    check(
      `${rel} 与当前源码编译结果一致`,
      norm(shipped) === norm(rebuilt),
      norm(shipped) === norm(rebuilt)
        ? '包里的产物确实由当前源码构建'
        : '包里的产物与源码编译结果不同 —— 源码改了没重新打包',
    );
  }
}

// ============================================================
// 3. 三个 P0 修复必须真的在包里
// ============================================================
//
// 上面那条已经能等价证明「产物与源码一致」，但它是**整体**比对：
// 一旦有人为了让它变绿而放宽比对，这几条就是最后一道具体防线。
// 每条都写清「对应哪个缺陷」，失败时能直接知道是哪次修复丢了。

const shippedSrc = fs.readFileSync(path.join(extDir, 'out/extension.js'), 'utf8');

check(
  'SCRIPT 区段支持在包里（快照不同构的修复）',
  /hasScriptBoundary/.test(shippedSrc),
  '标签丢失会让编辑器把 SCRIPT 区段当成不存在，保存时整段抹掉',
);

check(
  'apiHost 协议校验在包里（Cookie 劫持的修复）',
  /resolveApiHost/.test(shippedSrc) && /DEFAULT_API_HOST/.test(shippedSrc),
  '缺了它，把 apiHost 改成 javascript: 就能把会话 Cookie 发出去',
);

check(
  '维护态 503 不再被当成成功在包里（503 说谎的修复）',
  /res\.status\s*===\s*503/.test(shippedSrc) && /站点正在维护/.test(shippedSrc),
  '维护期接口返回 503 时必须显式抛错，不能当成空数据继续保存',
);

// ============================================================
// 4. 旧 bug 与契约字段
// ============================================================

const lines = shippedSrc.split('\n');
const defStart = lines.findIndex((l) => /async function apiFetch/.test(l));
check('产物里有 apiFetch 定义', defStart !== -1);

if (defStart !== -1) {
  let defEnd = defStart + 1;
  for (let i = defStart + 1; i < lines.length; i++) {
    if (/^\}/.test(lines[i])) {
      defEnd = i;
      break;
    }
  }
  const body = lines.slice(defStart, defEnd + 1).join('\n');
  check(
    'apiFetch 不调用自己（0.0.2 的递归栈溢出）',
    (body.match(/await apiFetch\s*\(/g) || []).length === 0,
  );
  check('apiFetch 用 fetch', (body.match(/await fetch\s*\(/g) || []).length >= 1);
}

check('isFragment 用 hasStyleBoundary', /hasStyleBoundary/.test(shippedSrc));
check('历史读 revisions', /data\.revisions/.test(shippedSrc));
check(
  '代码里不再读 show_frame 开关',
  !/userPreferences\.show_frame\s*[=!]/.test(
    shippedSrc
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join('\n'),
  ),
);

// ============================================================
// 5. manifest
// ============================================================

const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'package.json'), 'utf8'));

check('版本号与 package.json 一致', manifest.version === version, manifest.version + ' vs ' + version);
check('版本号不是已知有问题的 0.0.2', manifest.version !== '0.0.2', 'v' + manifest.version);
check('snippets 已注册', Array.isArray(manifest.contributes.snippets));
check('命令数 8', manifest.contributes.commands.length === 8);
check('main 指向 out/extension.js', manifest.main === './out/extension.js');
check(
  'apiHost 是 machine + restricted',
  manifest.contributes.configuration.properties['facesworld.apiHost'].scope === 'machine' &&
    manifest.contributes.configuration.properties['facesworld.apiHost'].restricted === true,
  '两个属性缺一个，工作区设置就能覆盖它',
);
check(
  'snippets 文件被打进包',
  fs.existsSync(path.join(extDir, 'snippets/facesworld.code-snippets')),
);

// 清理
fs.rmSync(tmp, { recursive: true, force: true });

console.log('\n' + (failures === 0 ? '全部通过' : '失败 ' + failures + ' 项'));
process.exitCode = failures === 0 ? 0 : 1;
