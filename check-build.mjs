// 打包前自检
//
// ── 为什么需要这个脚本 ───────────────────────────────────────
//
// 0.0.2 那个 vsix 是坏的：out/extension.js 里的 apiFetch 在函数体里
// 调用自己（`await apiFetch(...)`），async 函数在第一个 await 前同步执行，
// 于是无限递归，任何调用都立即栈溢出 —— 登录、开草稿、保存、历史、
// 建目录、检查更新，全部失效。
//
// 源码早就修好了（改回 fetch），但**没有重新打包**。发布出去的产物与
// 源码脱节，而没有任何机制能发现这件事。
//
// 这个脚本就是那个机制：它检查编译产物本身，不只是源码。打包前必须
// 跑通，否则不产 vsix。
//
// 跑法：node check-build.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let failures = 0;
function check(name, cond, detail) {
  if (!cond) failures++;
  console.log((cond ? 'PASS' : 'FAIL').padEnd(5), name, detail || '');
}

// ============================================================
// 1. 编译产物必须存在且比源码新
// ============================================================

const outFiles = ['out/extension.js', 'out/components.js', 'out/api.js', 'out/skeleton.js'];
for (const rel of outFiles) {
  const full = path.join(__dirname, rel);
  check(rel + ' 存在', fs.existsSync(full));
}

{
  // 源码已按职责拆成多个模块，取全部模块的最新 mtime
  const srcDir = path.join(__dirname, 'src');
  const srcMtime = Math.max(
    ...fs
      .readdirSync(srcDir)
      .filter((f) => f.endsWith('.ts'))
      .map((f) => fs.statSync(path.join(srcDir, f)).mtimeMs),
  );
  const outMtime = fs.statSync(path.join(__dirname, 'out/extension.js')).mtimeMs;

  check(
    '编译产物比源码新（源码改了要重新编译）',
    outMtime >= srcMtime,
    '源码 ' + new Date(srcMtime).toISOString() + ' / 产物 ' + new Date(outMtime).toISOString(),
  );
}

// ============================================================
// 2. 核心自检：apiFetch 不得调用自己
// ============================================================

{
  // apiFetch 已搬到 out/api.js，产物检查必须扫全部编译产物
  const src = ['out/extension.js', 'out/api.js', 'out/skeleton.js']
    .map((rel) => path.join(__dirname, rel))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n');
  const lines = src.split('\n');

  const defStart = lines.findIndex((l) => /async function apiFetch/.test(l));
  check('产物里有 apiFetch 定义', defStart !== -1);

  if (defStart !== -1) {
    // 定义体：从定义行到行首顶格的 "}"
    let defEnd = defStart + 1;
    for (let i = defStart + 1; i < lines.length; i++) {
      if (/^\}/.test(lines[i])) {
        defEnd = i;
        break;
      }
    }

    const body = lines.slice(defStart, defEnd + 1).join('\n');
    const selfCalls = (body.match(/await apiFetch\s*\(/g) || []).length;
    const fetchCalls = (body.match(/await fetch\s*\(/g) || []).length;

    check(
      'apiFetch 不调用自己（0.0.2 的致命 bug）',
      selfCalls === 0,
      selfCalls ? '定义体内出现 ' + selfCalls + ' 次 await apiFetch(' : '',
    );
    check('apiFetch 用的是 fetch', fetchCalls >= 1, '出现 ' + fetchCalls + ' 次');
  }

  // 兜底：全局扫一遍"apiFetch 定义体内部出现 apiFetch("
  // 上面的块已经把范围缩到定义体了，这里只做一个更粗的复核：
  // 任何 `await apiFetch(\`${path}\`` 形态都极可能是自我调用。
  const suspicious = (src.match(/await apiFetch\(`\$\{path\}`/g) || []).length;
  check('没有 await apiFetch(`${path}`) 形态的自我调用', suspicious === 0);
}

// ============================================================
// 3. 契约字段：与站点 API 的返回结构对齐
// ============================================================
//
// 这几条守的是"插件读的字段名，服务端真的会返回"。
// 0.0.2 里 show_frame 已经不存在于 bootstrap 响应，却仍被当作开关用，
// 导致 isFragment 恒为 false、保存全部失败。

{
  const src = fs.readFileSync(path.join(__dirname, 'out/extension.js'), 'utf8');

  // 只看代码行：注释里会提到这个字段是为了说明历史，不算违规。
  const codeLines = src
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\*/.test(l) && !/^\s*\/\*/.test(l))
    .join('\n');

  check(
    '不再依赖已废弃的 show_frame',
    !/userPreferences\.show_frame\s*[=!]/.test(codeLines) &&
      !/if\s*\(\s*!userPreferences\.show_frame/.test(codeLines),
    '站点 bootstrap 已不返回该字段',
  );

  check(
    'isFragment 依据 hasStyleBoundary / hasEditBoundary',
    /hasStyleBoundary/.test(src) && /hasEditBoundary/.test(src),
  );

  check(
    '历史版本读 revisions 字段',
    /data\.revisions/.test(src),
    '服务端返回 { path, revisions }',
  );

  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));

  check('版本号不是已知有问题的 0.0.2', manifest.version !== '0.0.2', 'v' + manifest.version);

  check('snippets 已注册', Array.isArray(manifest.contributes.snippets), '');
  if (Array.isArray(manifest.contributes.snippets)) {
    const sp = manifest.contributes.snippets[0];
    check(
      'snippets 指向的文件存在',
      fs.existsSync(path.join(__dirname, sp.path.replace(/^\.\//, ''))),
      sp.path,
    );
  }

  check(
    'main 指向 out/extension.js',
    manifest.main === './out/extension.js',
    manifest.main,
  );
}

// ============================================================
// 4. 命令声明与注册一一对应
// ============================================================
//
// 这里的"注册"是靠正则扫编译产物里的 registerCommand('facesworld.xxx'
// 字面量得到的。它有个已知的脆弱点：如果哪天把命令 ID 提成常量
//
//     const CMD_LOGIN = 'facesworld.login';
//     registerCommand(CMD_LOGIN, ...)
//
// 正则就匹配不到，registered 变成空数组 —— 而"注册的命令全部有声明"
// 是 `[].every(...)`，恒为 true。也就是说这种改写会让检查**静默失效**，
// 面板上仍然显示全绿。
//
// 所以下面加了：注册数为 0 时直接判失败。宁可红着让人来改正则，
// 也不能绿着什么都没检查。

{
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  const declared = manifest.contributes.commands.map((c) => c.command).sort();

  const src = fs.readFileSync(path.join(__dirname, 'out/extension.js'), 'utf8');
  const registered = [];
  const re = /registerCommand\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m[1].startsWith('facesworld.')) registered.push(m[1]);
  }
  const regSet = Array.from(new Set(registered)).sort();

  // 防静默失效：正则没扫到任何命令，说明它已经跟不上源码写法了。
  // 这不是"没有命令"，是"检查坏了" —— 必须响。
  check(
    '能从产物里扫出注册的命令（正则仍有效）',
    regSet.length > 0,
    regSet.length === 0
      ? '扫到 0 个 —— 命令 ID 可能已被提成常量，请更新上面那条正则'
      : regSet.length + ' 个',
  );

  check(
    '声明的命令全部有注册',
    declared.every((id) => regSet.indexOf(id) !== -1),
    '缺: ' + declared.filter((id) => regSet.indexOf(id) === -1).join(', ') || '',
  );
  check(
    '注册的命令全部有声明',
    regSet.every((id) => declared.indexOf(id) !== -1),
    '多: ' + regSet.filter((id) => declared.indexOf(id) === -1).join(', ') || '',
  );
  check('命令数量一致', declared.length === regSet.length, declared.length + ' / ' + regSet.length);
}

console.log('\n' + (failures === 0 ? '全部通过' : '失败 ' + failures + ' 项'));
process.exitCode = failures === 0 ? 0 : 1;
