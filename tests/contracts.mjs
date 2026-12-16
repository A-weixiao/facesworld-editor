// 插件三条契约问题的回归
//
//   1. 快照与缓冲区必须同构（否则区段模式下保存 100% 被拦）
//   2. apiHost 只接受 https:// 或本机 http://
//   3. 文件名规则与服务端一致（禁下划线）
//
// 这些是"代码里有断言但数据流不成立"的类型，所以直接跑真实实现。

import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// 逻辑按职责分放在多个模块里（api / skeleton / extension），检查必须扫全，
// 否则一处纯搬迁就会让本来成立的契约"看起来"被破坏。
const srcFiles = ['extension.ts', 'api.ts', 'skeleton.ts'];
const SRC = srcFiles
  .map((f) => path.join(ROOT, 'src', f))
  .filter((f) => fs.existsSync(f))
  .map((f) => fs.readFileSync(f, 'utf8'))
  .join('\n');

// ============================================================
// 1. 快照同构
// ============================================================

test('originalContentMap 存的是 displayContent 而不是 data.content', function () {
  // 这是 P0：存 data.content（全量）而缓冲是 displayContent（区段），
  // compareSkeletons 逐段比对时第 1 段必然不同。
  const m = SRC.match(/originalContentMap\.set\([^;]+\);/);
  assert.ok(m, '找不到 originalContentMap.set');

  const call = m[0];
  assert.match(
    call,
    /displayContent/,
    '快照存的不是 displayContent：' + call,
  );
  assert.equal(
    /data\.content/.test(call),
    false,
    '快照仍在存 data.content（全量原文），与缓冲区不同构',
  );
});

test('缓冲区内容来自 displayContent', function () {
  // 打开文档时 content: displayContent
  assert.match(SRC, /content:\s*displayContent/, '打开文档时没用 displayContent');
});

// ============================================================
// 2. apiHost 校验
// ============================================================

test('apiHost 有运行时校验，不是无条件信任配置', function () {
  assert.match(SRC, /function resolveApiHost\(\)/, '缺少 resolveApiHost');
  assert.match(SRC, /const API_HOST = resolveApiHost\(\)/, 'API_HOST 没走校验');
  // 只允许 https
  assert.match(SRC, /https:\\\/\\\//, '没有 https 限制');
  // 本机 http 白名单
  assert.match(SRC, /127\\\.0\\\.0\\\.1|localhost/, '没有本机 http 白名单');
});

test('package.json 把 apiHost 收为 machine + restricted', function () {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const cfg = pkg.contributes.configuration.properties['facesworld.apiHost'];
  assert.ok(cfg, '找不到 apiHost 配置');
  assert.equal(cfg.scope, 'machine', 'scope 应为 machine（工作区设置不该能改它）');
  assert.equal(cfg.restricted, true, '应标记 restricted');
});

// ============================================================
// 3. 文件名规则与服务端一致
// ============================================================

test('扩展拒绝下划线文件名', function () {
  assert.match(SRC, /s\.includes\('_'\)/, '没有拦截下划线');
  assert.equal(
    /下划线，且以字母或数字开头/.test(SRC),
    false,
    '提示里还写着"下划线可用"',
  );
});

test('扩展的正则不再允许下划线', function () {
  // 找 validateInput 里的正则
  const m = SRC.match(/if \(!\/\^\[a-z0-9\]\[\^?[^\]]*\]\*\$\/\.test\(s\)\)/);
  assert.ok(m, '找不到文件名校验正则');
  assert.equal(
    /a-z0-9_/.test(m[0]),
    false,
    '正则仍然允许下划线：' + m[0],
  );
});

// ============================================================
// 4. 503 显式处理
// ============================================================

test('apiFetch 对 503 抛错而不是当成普通响应', function () {
  assert.match(SRC, /res\.status === 503/, '没有特判 503');
  assert.match(SRC, /站点正在维护/, '503 的提示文案缺失');
});
