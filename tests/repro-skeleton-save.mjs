// 复现：区段模式下骨架校验恒定失败
//
// extension.ts 在打开草稿时：
//   originalContentMap.set(uri, data.content)   ← 全量云端原文
// 而比较时：
//   compareSkeletons(originalContent, doc.getText())
//                                              ↑ 只有两个区段的缓冲
//
// 两边的"段"数量相同（都是 3），但内容完全不同 → 第 1 段就判失败。
//
// 跑法：node tests/repro-skeleton-save.mjs（在 facesworld-editor 下）

import assert from 'node:assert/strict';

// ---- 从 extension.ts 抄来的同一份实现 ----
function compareSkeletons(originalText, currentText) {
  const normOriginal = originalText.replace(/\r\n/g, '\n');
  const normCurrent = currentText.replace(/\r\n/g, '\n');

  const getSegments = (text) => {
    const segments = [];
    let pos = 0;
    const pairs = [
      { start: '<!-- STYLE_START -->', end: '<!-- STYLE_END -->' },
      { start: '<!-- EDIT_START -->', end: '<!-- EDIT_END -->' },
    ];

    for (const p of pairs) {
      const startIdx = text.indexOf(p.start);
      if (startIdx !== -1) {
        segments.push(text.slice(pos, startIdx + p.start.length));
        const endIdx = text.indexOf(p.end, startIdx);
        if (endIdx !== -1) {
          pos = endIdx;
        }
      } else {
        return ['ERROR_MISSING_MARKER'];
      }
    }
    segments.push(text.slice(pos));
    return segments;
  };

  const origSegments = getSegments(normOriginal);
  const currSegments = getSegments(normCurrent);

  if (origSegments[0] === 'ERROR_MISSING_MARKER' || currSegments[0] === 'ERROR_MISSING_MARKER') {
    if (origSegments[0] === 'ERROR_MISSING_MARKER' && currSegments[0] === 'ERROR_MISSING_MARKER') {
      if (normOriginal !== normCurrent) {
        return '由于文件没有标记，系统进行了全文比对：发现非正文区域（或整体结构）被修改！';
      }
      return null;
    }
    return '文件结构缺失关键标记（STYLE / EDIT），骨架已被破坏，拒绝上传！';
  }

  if (origSegments.length !== currSegments.length) {
    return '骨架分段数量不一致，检测到结构被破坏！';
  }

  for (let i = 0; i < origSegments.length; i++) {
    const a = origSegments[i].replace(/\s+/g, '');
    const b = currSegments[i].replace(/\s+/g, '');
    if (a !== b) {
      return `骨架文件第 ${i + 1} 段被修改，只能编辑标记内的内容！`;
    }
  }
  return null;
}

// ---- 样本：真实的云端草稿（全量） ----
const FULL = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
  <title>测试</title>
  <!-- STYLE_START -->
  .a { color: red; }
  <!-- STYLE_END -->
</head>
<body>
  <div class="page-container">
    <!-- EDIT_START -->
    原始正文
    <!-- EDIT_END -->
  </div>
</body>
</html>`;

// ---- 缓冲区：只含两个区段的显示内容 ----
const BUFFER = `<!-- STYLE_START -->
  .a { color: red; }
  <!-- STYLE_END -->

<!-- EDIT_START -->
原始正文
<!-- EDIT_END -->`;

console.log('=== 现状：快照用全量，缓冲用区段 ===');
const fullSegs = FULL.replace(/\r\n/g, '\n');
const bufSegs = BUFFER.replace(/\r\n/g, '\n');

function segCount(t) {
  let n = 0;
  if (t.indexOf('<!-- STYLE_START -->') !== -1) n++;
  if (t.indexOf('<!-- EDIT_START -->') !== -1) n++;
  return n;
}
console.log('  全量原文段数: ' + segCount(fullSegs));
console.log('  区段缓冲段数: ' + segCount(bufSegs));

const result = compareSkeletons(FULL, BUFFER);
console.log('  compareSkeletons → ' + JSON.stringify(result));

assert.ok(result !== null, '应当被拦截（复现成功）');
assert.match(result, /第 1 段/, '应当在第 1 段就失败');
console.log('  ✓ 复现成立：保存 100% 被拦截\n');

// ---- 修复：快照也存显示内容 ----
console.log('=== 修复：快照存 displayContent ===');
const fixed = compareSkeletons(BUFFER, BUFFER);
console.log('  compareSkeletons → ' + JSON.stringify(fixed));
assert.equal(fixed, null, '修好后应当通过');

console.log('\n=== 用户改了正文，仍然应当通过 ===');
const edited = BUFFER.replace('原始正文', '改过的正文');
const afterEdit = compareSkeletons(BUFFER, edited);
console.log('  compareSkeletons → ' + JSON.stringify(afterEdit));
assert.equal(afterEdit, null, '改正文不该被拦');

console.log('\n=== 用户改了骨架，应当被拦 ===');
const brokenSkeleton = BUFFER.replace('<!-- EDIT_END -->', '<!-- EDIT_END --> x');
const broken = compareSkeletons(BUFFER, brokenSkeleton);
console.log('  compareSkeletons → ' + JSON.stringify(broken));
assert.ok(broken !== null, '改骨架应当被拦');

console.log('\n全部通过');
