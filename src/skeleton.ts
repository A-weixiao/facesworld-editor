import * as vscode from 'vscode';

// 严格比对骨架（分4部分切分对比法）
export function compareSkeletons(originalText: string, currentText: string): string | null {
  const normOriginal = originalText.replace(/\r\n/g, '\n');
  const normCurrent = currentText.replace(/\r\n/g, '\n');

  const getSegments = (text: string) => {
    const segments: string[] = [];
    let pos = 0;

    // 三个区段都要认。
    //
    // 原先这里固定只看 STYLE / EDIT，SCRIPT 被注释掉了。于是带 SCRIPT 标记
    // 的文件：比对时找不到那两个标记就直接判"骨架已被破坏"，而服务端其实
    // 完全支持它。两边对同一份文件的理解不一致。
    //
    // 改成"文件里有哪几个区段，就比哪几个"：只要原快照里有某个标记，
    // 当前缓冲里也必须有一对，且标记之间的内容一致。这样：
    //   · 只有 SCRIPT 的文件能正常保存
    //   · 三个都有的文件也逐段校验
    //   · 少写一个标记会被判"缺失"
    const pairs = [
      { start: '<!-- STYLE_START -->', end: '<!-- STYLE_END -->' },
      { start: '<!-- EDIT_START -->', end: '<!-- EDIT_END -->' },
      { start: '<!-- SCRIPT_START -->', end: '<!-- SCRIPT_END -->' }
    ];

    // 原快照里存在哪些区段，就要求当前文本也有哪些
    const required = pairs.filter((p) => normOriginal.indexOf(p.start) !== -1);
    const activePairs = required.length > 0 ? required : pairs;

    for (const p of activePairs) {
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

  if (origSegments[0] === "ERROR_MISSING_MARKER" || currSegments[0] === "ERROR_MISSING_MARKER") {
    if (origSegments[0] === "ERROR_MISSING_MARKER" && currSegments[0] === "ERROR_MISSING_MARKER") {
      if (normOriginal !== normCurrent) {
        return "由于文件没有标记，系统进行了全文比对：发现非正文区域（或整体结构）被修改！";
      }
      return null;
    }
    return "文件结构缺失关键标记（STYLE / EDIT），骨架已被破坏，拒绝上传！";
  }

  if (origSegments.length !== currSegments.length) {
    return "骨架分段数量不一致，检测到结构被破坏！";
  }

  for (let i = 0; i < origSegments.length; i++) {
    if (origSegments[i] !== currSegments[i]) {
      return `页面骨架的第 ${i + 1} 部分（非编辑区域）被外部修改了。请恢复原样，或从云端重新拉取。`;
    }
  }

  return null;
}

// 提取区段内容
export function extractSection(text: string, startMark: string, endMark: string): string | null {
  const a = text.indexOf(startMark);
  if (a === -1) {
    return null;
  }
  const b = text.indexOf(endMark, a + startMark.length);
  if (b === -1) {
    return null;
  }
  return text.slice(a + startMark.length, b);
}

/**
 * 粗粒度的行级差异统计。
 *
 * 不需要精确的 LCS 对齐——目的是让用户在保存前看到"这次改动有多大"。
 * 用行内容的多重集比较：原文有而新文没有的行算删除，反之算新增。
 * 对"改了几个字"这类场景，结果会同时计入新增与删除，符合直觉。
 */
export function diffStat(before: string, after: string): { added: number; removed: number } {
  const split = (s: string) =>
    s
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

  const a = split(before);
  const b = split(after);

  const countMap = new Map<string, number>();
  for (const line of a) {
    countMap.set(line, (countMap.get(line) || 0) + 1);
  }

  let added = 0;
  for (const line of b) {
    const n = countMap.get(line) || 0;
    if (n > 0) {
      countMap.set(line, n - 1);
    } else {
      added++;
    }
  }

  let removed = 0;
  for (const n of countMap.values()) {
    removed += n;
  }

  return { added, removed };
}

/**
 * 用 VS Code 原生 diff 视图展示"云端版本 → 当前编辑内容"。
 *
 * 两个虚拟文档用只读 scheme 打开，不落盘、不进工作区。
 */
export async function showDiff(
  before: string,
  after: string,
  draftPath: string,
): Promise<void> {
  const label = draftPath.replace(/^\/?drafts\//, '').replace(/\.html?$/i, '');

  const left = await vscode.workspace.openTextDocument({
    content: before,
    language: 'html',
  });
  const right = await vscode.workspace.openTextDocument({
    content: after,
    language: 'html',
  });

  await vscode.commands.executeCommand(
    'vscode.diff',
    left.uri,
    right.uri,
    `${label}：云端 ↔ 当前`,
    { preview: true },
  );
}
