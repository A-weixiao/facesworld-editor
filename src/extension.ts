import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { COMPONENT_LIBRARY } from './components';

// 顶部变量
/**
 * 解析 API 地址。
 *
 * apiHost 决定会话 Cookie 发往哪个主机，所以不能无条件信任配置值：
 *
 *   · 只接受 https://
 *   · 允许 http:// 仅限本机（127.0.0.1 / localhost），供本地调试
 *   · 其余（http:// 外网、file:、javascript: 等）一律回退默认值
 *
 * 为什么还要运行时兜底：package.json 里已把它收成 machine + restricted，
 * 但那只能挡住"克隆别人的仓库被 .vscode/settings.json 改掉"这一条路径
 * （工作区设置不再生效）。用户自己手改用户级设置仍然有效，所以真正
 * 决定请求发往哪里时再校验一次。
 */
const DEFAULT_API_HOST = 'https://facesworld.gn0.cc';

function resolveApiHost(): string {
  const raw = vscode.workspace.getConfiguration('facesworld').get<string>('apiHost') || '';
  const value = String(raw).trim().replace(/\/+$/, '');
  if (!value) return DEFAULT_API_HOST;

  if (/^https:\/\/[^\s]+$/i.test(value)) return value;
  // 本机 http 用于对接本地 wrangler pages dev
  if (/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(value)) return value;

  // 不合法：提示一次，回退默认值，绝不把 Cookie 发出去
  vscode.window.showWarningMessage(
    `facesworld.apiHost 的值不被接受（${value}）。只允许 https:// 或本机 http://，已回退到默认地址。`,
  );
  return DEFAULT_API_HOST;
}

const API_HOST = resolveApiHost();
const SID_KEY = 'facesworld.sid';
let sessionCookie = '';
const draftPathMap = new Map<string, string>();
const isFragmentModeMap = new Map<string, boolean>();
const originalContentMap = new Map<string, string>();

// 网络请求超时。网站侧的送信调用也用了同样的 15 秒上限。
// 不设超时的话，网络卡住时命令会一直挂着，用户只看到进度条转圈。
const REQUEST_TIMEOUT_MS = 15000;

/**
 * 统一的 API 请求封装。
 *
 * 相比裸 fetch 多做三件事：
 *   1. 超时中断（AbortController），避免命令无限挂起
 *   2. 自动带上会话 Cookie（除显式传入时）
 *   3. 401 时提示重新登录（会话过期的唯一可靠信号）
 *
 * @param path  以 / 开头的 API 路径，如 '/api/draft'
 * @param init  传给 fetch 的其余选项；headers 会与会话 Cookie 合并
 */
async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  // 调用方可以覆盖 Cookie（登录时用的是旧会话探测）
  const headers: Record<string, string> = {
    Cookie: sessionCookie,
    ...((init.headers as Record<string, string>) || {}),
  };

  try {
    // 注意：这里必须是 fetch，不能是 apiFetch。
    //
    // 这里曾经写成 apiFetch，等于函数递归调用自己 —— 每个请求都会
    // 立刻抛 RangeError: Maximum call stack size exceeded，全部 16 个
    // 调用点一起瘫痪，而 tsc 认为"函数调用自己"完全合法，编译照过。
    const res = await fetch(`${API_HOST}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    });

    // 会话过期：明确提示，而不是让后续调用静默失败
    if (res.status === 401 && path !== '/api/account/login') {
      vscode.window.showWarningMessage('登录状态已失效，请重新登录。', '去登录').then((a) => {
        if (a === '去登录') vscode.commands.executeCommand('facesworld.login');
      });
    }

    // 维护期：503 必须显式告知。
    //
    // 以前只特判 401，503 被当作普通响应往下走 —— 各调用方随后把空结果
    // 解释成事实，于是出现三处"主动说谎"：
    //   · 草稿列表 → "你还没有草稿"（用户以为被删光）
    //   · 更新检查 → "✅ 本地已是最新"
    //   · 本地目录 → "已创建成功！"（其实是空目录）
    //
    // 桌面端 api.js 早就为此抛 ApiError(503) 并提示"站点正在维护"。
    // 同一个后端状态，两个客户端一个说真话一个说假话。
    if (res.status === 503) {
      throw new Error('站点正在维护，暂时无法访问。请稍后再试。');
    }

    return res;
  } catch (e: any) {
    if (e && e.name === 'AbortError') {
      throw new Error(`请求超时（${REQUEST_TIMEOUT_MS / 1000} 秒）：${path}`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// 偏好设置变量
//
// 这里曾经有 show_frame。它对应服务端的 users.show_frame 列，但站点的
// update-preferences.js 已明写"showFrame 已移除"，bootstrap 也不再返回
// 这个字段 —— 于是它永远是 undefined，"取不到就当 true"的默认值让
// 下面依赖它的分支永远走不到。现在只留真正有用的 tab_size。
let userPreferences = {
  tab_size: 2
};

// 当前登录用户名。上传图片时写入 license_meta.author，
// 网站侧会展示为「作者：xxx」。
let currentUsername = '';

async function fetchUserPreferences() {
  try {
    const res = await apiFetch('/api/account/bootstrap');
    const data: any = await res.json();
    if (res.ok && data.user) {
      userPreferences.tab_size = data.user.tab_size || 2;
      currentUsername = data.user.username || '';
    }
  } catch (e) {
    console.error('获取用户偏好失败', e);
  }
}

// 严格比对骨架（分4部分切分对比法）
function compareSkeletons(originalText: string, currentText: string): string | null {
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
function extractSection(text: string, startMark: string, endMark: string): string | null {
  const a = text.indexOf(startMark);
  if (a === -1) return null;
  const b = text.indexOf(endMark, a + startMark.length);
  if (b === -1) return null;
  return text.slice(a + startMark.length, b);
}

/**
 * 粗粒度的行级差异统计。
 *
 * 不需要精确的 LCS 对齐——目的是让用户在保存前看到"这次改动有多大"。
 * 用行内容的多重集比较：原文有而新文没有的行算删除，反之算新增。
 * 对"改了几个字"这类场景，结果会同时计入新增与删除，符合直觉。
 */
function diffStat(before: string, after: string): { added: number; removed: number } {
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
async function showDiff(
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

export function activate(context: vscode.ExtensionContext) {
  console.log('Face\'s World 插件已启动');

  // 从 SecretStorage 恢复上次登录的会话
  context.secrets.get(SID_KEY).then((saved) => {
    if (saved) sessionCookie = saved;
  });

  // ==========================================
  // 1. 登录命令
  // ==========================================
  let loginCmd = vscode.commands.registerCommand('facesworld.login', async () => {
    const username = await vscode.window.showInputBox({ prompt: '请输入 Face\'s World 用户名' });
    if (!username) return;
    
    const password = await vscode.window.showInputBox({ prompt: '请输入密码', password: true });
    if (!password) return;

    try {
      const res = await apiFetch('/api/account/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data: any = await res.json();
      
      if (res.ok && data.user) {
        const cookieHeader = res.headers.get('set-cookie');
        let newCookie = '';
        if (cookieHeader) {
          const match = cookieHeader.match(/sid=[^;]+/);
          if (match) newCookie = match[0];
        }

        // --- 多账号检测 ---
        //
        // 原实现会向 /api/plugin-report-alt 上报"账号切换"事件，但服务端
        // 从未实现该端点（functions/api 下没有这个文件），所以每次登录都
        // 在发一个注定 404 的请求，异常被 catch 静默吞掉。
        //
        // 现在改为纯本地提示：检测到换了账号时，清理上一个账号留下的
        // 文档状态。这比"上报给服务器"更能解决实际问题——若不清理，
        // 已打开的旧账号草稿仍留在 draftPathMap 里，Ctrl+S 会用新账号的
        // 会话把旧账号的内容写回云端。
        const oldCookie = await context.secrets.get(SID_KEY);
        if (oldCookie && newCookie && oldCookie !== newCookie) {
          try {
            const oldUserRes = await apiFetch('/api/account/bootstrap', {
              headers: { Cookie: oldCookie },
            });
            const oldUserData: any = await oldUserRes.json();
            const switched =
              oldUserData?.user && oldUserData.user.id !== data.user.id;

            if (switched) {
              // 旧账号的文档状态全部失效，清空以免跨账号误写
              draftPathMap.clear();
              isFragmentModeMap.clear();
              originalContentMap.clear();

              vscode.window.showWarningMessage(
                `检测到账号切换：${oldUserData.user.username} → ${data.user.username}。` +
                  '已打开的其他账号草稿需要重新拉取后再保存。',
              );
            }
          } catch (e) {
            // 旧会话已失效属正常情况，不打扰用户
            console.warn('多账号检测失败（旧会话可能已过期）', e);
          }
        }

        sessionCookie = newCookie;
        await context.secrets.store(SID_KEY, sessionCookie);
        vscode.window.showInformationMessage(`登录成功！欢迎，${data.user.username}`);
        await fetchUserPreferences();
      } else {
        vscode.window.showErrorMessage(`登录失败: ${data.error || '未知错误'}`);
      }
    } catch (e: any) {
      vscode.window.showErrorMessage(`网络错误: ${e.message}`);
    }
  });

  // ==========================================
  // 2. 新建云端草稿
  // ==========================================
  //
  // 服务端 POST /api/draft 会按模板生成带 STYLE/EDIT 标记的 HTML 骨架，
  // 并写入 drafts 索引。这里只需要文件名与标题。
  //
  // 文件名规则：只允许小写字母、数字、连字符、下划线，最终存为
  // drafts/<name>.html。中文标题另填，不参与文件名。
  let newDraftCmd = vscode.commands.registerCommand('facesworld.newDraft', async () => {
    if (!sessionCookie) {
      const action = await vscode.window.showWarningMessage('请先登录', '去登录');
      if (action === '去登录') vscode.commands.executeCommand('facesworld.login');
      return;
    }

    const fileName = await vscode.window.showInputBox({
      prompt: '文件名（英文小写、数字、连字符；不需要写 .html）',
      placeHolder: 'level-5-3-library',
      validateInput(v) {
        const s = (v || '').trim();
        if (!s) return '文件名不能为空';
        // 下划线是服务端保留字符：drafts.js 对含下划线的文件名直接 400
        // （old- / trimmed- / _edit_ 等系统前缀要用它）。
        //
        // 这里曾经允许下划线、提示里还写"下划线可用"，用户被自己的工具
        // 一路引导到必然失败的那一步。校验必须与服务端一致。
        if (s.includes('_')) {
          return '不能用下划线 _（系统保留），请改用连字符 -';
        }
        if (!/^[a-z0-9][a-z0-9-]*$/.test(s)) {
          return '只能用英文小写字母、数字、连字符，且以字母或数字开头';
        }
        if (/-$/.test(s) || /--/.test(s)) {
          return '连字符不能出现在结尾，也不能连续出现';
        }
        return null;
      },
    });
    if (!fileName) return;

    const title = await vscode.window.showInputBox({
      prompt: '页面标题（显示在页面顶部与草稿列表中）',
      placeHolder: 'Level 5.3 普罗米修斯藏书馆',
    });
    if (title === undefined) return;

    const tagsInput = await vscode.window.showInputBox({
      prompt: '标签（可选，用逗号分隔）',
      placeHolder: '区域,故事',
    });

    const tags = (tagsInput || '')
      .split(/[,，]/)
      .map((t) => t.trim())
      .filter(Boolean);

    try {
      const res = await apiFetch('/api/draft', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'page',
          fileName: fileName.trim(),
          title: (title || '').trim(),
          tags,
        }),
      });
      const data: any = await res.json();

      if (!res.ok || !data.success) {
        vscode.window.showErrorMessage(`创建失败：${data.error || res.status}`);
        return;
      }

      const draftPath = data.entry?.path || `drafts/${fileName.trim()}.html`;
      vscode.window.showInformationMessage(`已创建草稿：${draftPath}`);

      // 创建后直接打开，省一次「打开云端草稿」的操作
      const open = await vscode.window.showInformationMessage('要现在打开吗？', '打开', '稍后');
      if (open === '打开') {
        await fetchAndOpenDocument(draftPath);
      }
    } catch (e: any) {
      vscode.window.showErrorMessage(`创建失败：${e.message}`);
    }
  });

  // ==========================================
  // 3. 拉取并打开草稿列表
  // ==========================================
  let openDraftCmd = vscode.commands.registerCommand('facesworld.openDraft', async () => {
    if (!sessionCookie) {
      const action = await vscode.window.showWarningMessage('请先登录', '去登录');
      if (action === '去登录') vscode.commands.executeCommand('facesworld.login');
      return;
    }

    try {
      const res = await apiFetch('/api/draft');
      const drafts: any = await res.json();
      
      if (!Array.isArray(drafts) || drafts.length === 0) {
        vscode.window.showInformationMessage('你还没有草稿');
        return;
      }

      const items = drafts.map((d: any) => ({
        label: `$(file-code) ${d.title || d.path}`,
        description: d.path,
        detail: `最后修改: ${d.date}`,
        path: d.path
      }));

      const selected = await vscode.window.showQuickPick(items, { placeHolder: '选择要编辑的草稿' });
      if (!selected) return;
      await fetchAndOpenDocument(selected.path);
    } catch (e: any) {
      vscode.window.showErrorMessage(`获取列表失败: ${e.message}`);
    }
  });

  async function fetchAndOpenDocument(draftPath: string) {
    try {
      const res = await apiFetch(
        `/api/page/content?path=${encodeURIComponent(draftPath)}`,
      );
      const data: any = await res.json();
      if (!res.ok) throw new Error(data.error || '获取内容失败');

      let displayContent = data.content;
      let isFragment = false;

      // 判定该用「区段模式」还是「整篇模式」。
      //
      // 这里曾经看 userPreferences.show_frame，而那个字段是历史遗留：
      // 服务端 bootstrap 的 SELECT 里查了 show_frame，返回的 userInfo
      // 对象里却没有它（站点 update-preferences.js 的注释也写着
      // "showFrame 已移除"）。于是 data.user.show_frame === undefined，
      // `undefined !== false` 恒真 → show_frame 恒为 true → 下面这个
      // `if (!show_frame)` 永远不成立 → isFragment 恒为 false。
      //
      // 后果是保存时走 payload.content 整篇覆盖，而服务端对带骨架标记的
      // 文件明确拒绝整篇写入（返回 400）。草稿都是带标记的，所以
      // **任何草稿保存都失败**。
      //
      // 正确依据是服务端在同一个响应里直接给出的边界标志：
      // hasStyleBoundary / hasEditBoundary / hasScriptBoundary。有标记就必须区段写入。
      //
      // SCRIPT 区段容易漏：服务端 page-content.js 早已真正实现它，并且在
      // 文件带 SCRIPT 标记时要求 body.script。客户端只认前两个标志的话，
      // 一个仅有 SCRIPT 标记的文件会被判成"没有区段"→ 走整篇覆盖 →
      // 服务端看到有标记 → 400，且不给任何"缺 SCRIPT 支持"的提示。
      if (data.hasScriptBoundary && !(data.hasStyleBoundary || data.hasEditBoundary)) {
        isFragment = true;
        const parts = [];
        parts.push(`<!-- SCRIPT_START -->\n${(data.script || '').trim()}\n<!-- SCRIPT_END -->`);
        if (parts.length > 0) displayContent = parts.join('\n\n');
      } else if (data.hasStyleBoundary || data.hasEditBoundary || data.hasScriptBoundary) {
        isFragment = true;
        const parts = [];
        if (data.hasStyleBoundary) parts.push(`<!-- STYLE_START -->\n${(data.style || '').trim()}\n<!-- STYLE_END -->`);
        if (data.hasEditBoundary) parts.push(`<!-- EDIT_START -->\n${(data.editable || '').trim()}\n<!-- EDIT_END -->`);
        if (data.hasScriptBoundary) parts.push(`<!-- SCRIPT_START -->\n${(data.script || '').trim()}\n<!-- SCRIPT_END -->`);
        if (parts.length > 0) displayContent = parts.join('\n\n');
      }

      const doc = await vscode.workspace.openTextDocument({
        content: displayContent,
        language: 'html'
      });
      
      draftPathMap.set(doc.uri.toString(), draftPath);
      isFragmentModeMap.set(doc.uri.toString(), isFragment);
      // 快照必须与用户实际编辑的内容同构。
      //
      // 这里原先是 data.content（云端全量原文），而缓冲区是 displayContent
      // （只有两个区段）。compareSkeletons 逐段比对两者 —— 段数虽然相同，
      // 但第 1 段一边是 "<!DOCTYPE html>…"，另一边是
      // "<!-- STYLE_START -->"，永远不同。
      //
      // 结果就是区段模式下 **每次保存都被判"第 1 段被修改"**，0.0.3 修好的
      // hasStyleBoundary 契约根本没机会生效 —— 那次修的是"用哪个标志判断"，
      // 没修"快照和缓冲区是否同构"。
      originalContentMap.set(doc.uri.toString(), displayContent);
      
      const editor = await vscode.window.showTextDocument(doc);
      editor.options.tabSize = userPreferences.tab_size;
      editor.options.insertSpaces = true;

      vscode.window.setStatusBarMessage(`已打开: ${draftPath}`, 3000);
    } catch (e: any) {
      vscode.window.showErrorMessage(`打开失败: ${e.message}`);
    }
  }

  // ==========================================
  // 3. 保存命令 (绑定 Ctrl+S)
  // ==========================================
  let saveCmd = vscode.commands.registerCommand('facesworld.saveDraft', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;

    const doc = editor.document;
    const docUri = doc.uri.toString();
    let draftPath = draftPathMap.get(docUri);
    let content = doc.getText();

    if (!draftPath && doc.uri.scheme === 'file') {
      const filePath = doc.uri.fsPath.replace(/\\/g, '/');
      const match = filePath.match(/\/drafts\/([^\/]+\.html?)$/);
      if (match) draftPath = `/drafts/${match[1]}`;
    }

    // 不是 Face's World 草稿：回落到普通保存。
    //
    // 这个命令绑定了 Ctrl+S。若在此直接 return，用户按 Ctrl+S 想保存的
    // 普通文件就不会落盘 —— 表面无反应，实际丢改动。
    // 所以必须显式调用编辑器的保存命令再返回。
    if (!draftPath) {
      await vscode.commands.executeCommand('workbench.action.files.save');
      return;
    }

    try {
      const originalContent = originalContentMap.get(docUri);
      if (!originalContent) {
        vscode.window.showErrorMessage('找不到云端原始文件快照，请重新拉取该草稿。');
        return;
      }

      const errorMsg = compareSkeletons(originalContent, content);
      if (errorMsg) {
        vscode.window.showErrorMessage(`❌ 上传被拦截：${errorMsg}`);
        return; 
      }

      // 保存前确认：先给出改动摘要，用户确认后才真正上传。
      //
      // Ctrl+S 会直接覆盖云端内容，而骨架校验只保护标记外的结构——
      // 标记内的错误（比如误删一整段）它是拦不住的。上传前给一次
      // 可核对的机会，成本很低。
      //
      // 用 fw.confirmBeforeSave 控制，默认开启；嫌烦可以关掉。
      const confirmBeforeSave =
        vscode.workspace.getConfiguration('facesworld').get<boolean>('confirmBeforeSave') ?? true;

      if (confirmBeforeSave) {
        // 统计增删行数，给一个比"确定要保存吗"更有信息量的提示
        const stat = diffStat(originalContent, content);

        if (stat.added === 0 && stat.removed === 0) {
          const go = await vscode.window.showInformationMessage(
            '内容与云端一致，无需上传。',
            '仍然上传',
            '取消',
          );
          if (go !== '仍然上传') return;
        } else {
          const choice = await vscode.window.showInformationMessage(
            `即将上传到 ${draftPath}：+${stat.added} 行 / -${stat.removed} 行`,
            { modal: true },
            '查看差异',
            '直接上传',
          );
          if (choice === '查看差异') {
            await showDiff(originalContent, content, draftPath);
            // 看完差异后不自动上传，让用户自己再按一次 Ctrl+S——
            // 避免"看了一眼就被上传"的意外
            return;
          }
          if (choice !== '直接上传') return;
        }
      }

      vscode.window.setStatusBarMessage(`正在保存 ${draftPath} 到云端...`, 2000);
      
      const isFragment = isFragmentModeMap.get(docUri) || false;
      let payload: any = { path: draftPath };

      if (isFragment) {
        const st = extractSection(content, '<!-- STYLE_START -->', '<!-- STYLE_END -->');
        const ed = extractSection(content, '<!-- EDIT_START -->', '<!-- EDIT_END -->');
        // SCRIPT 区段必须一起发：服务端 hasScript 分支要求 body.script，
        // 文件有标记而没带这个字段会 400。
        const sc = extractSection(content, '<!-- SCRIPT_START -->', '<!-- SCRIPT_END -->');
        if (st !== null) payload.style = st;
        if (ed !== null) payload.editable = ed;
        if (sc !== null) payload.script = sc;
      } else {
        payload.content = content;
      }

      const res = await apiFetch('/api/page/content', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      
      if (res.status === 409) {
        vscode.window.showErrorMessage('❌ 保存冲突：页面已被他人修改。请备份你的代码，然后重新拉取云端草稿。');
        return;
      }

      const data: any = await res.json();
      
      if (res.ok && data.success) {
        await doc.save();
        vscode.window.showInformationMessage(`✅ 已同步到云端: ${draftPath}`);
      } else {
        vscode.window.showErrorMessage(`保存失败: ${data.error || '未知错误'}`);
      }
    } catch (e: any) {
      vscode.window.showErrorMessage(`网络错误: ${e.message}`);
    }
  });

  // ==========================================
  // 4. 锁定页面骨架 (禁止编辑非标记区域)
  // ==========================================
  let isReverting = false;
  
  const changeListener = vscode.workspace.onDidChangeTextDocument(async (event) => {
    if (isReverting) return;

    const docUri = event.document.uri.toString();
    const draftPath = draftPathMap.get(docUri);
    if (!draftPath) return;

    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document !== event.document) return;

    const text = event.document.getText();
    
    // 只保留 EDIT 和 STYLE 的可编辑区
    const markers = [
      { start: '<!-- EDIT_START -->', end: '<!-- EDIT_END -->' },
      { start: '<!-- STYLE_START -->', end: '<!-- STYLE_END -->' }
    ];
    const editableRanges: { start: number, end: number }[] = [];
    for (const marker of markers) {
      const startIdx = text.indexOf(marker.start);
      if (startIdx !== -1) {
        const endIdx = text.indexOf(marker.end, startIdx);
        if (endIdx !== -1) {
          editableRanges.push({ start: startIdx + marker.start.length, end: endIdx });
        }
      }
    }

    for (const change of event.contentChanges) {
      const changeStart = event.document.offsetAt(change.range.start);
      const changeEnd = event.document.offsetAt(change.range.end);
      const isInsideEditable = editableRanges.some(range => changeStart >= range.start && changeEnd <= range.end);

      if (!isInsideEditable) {
        isReverting = true;
        await vscode.commands.executeCommand('undo');
        isReverting = false;
        vscode.window.setStatusBarMessage('⚠️ 页面骨架已被锁定，只能在标记区域内编辑！', 3000);
        break; 
      }
    }
  });
  
  // ==========================================
  // 5. 创建本地开发目录 (带自动配置)
  // ==========================================
  let initLocalWorkspaceCmd = vscode.commands.registerCommand('facesworld.initLocalWorkspace', async () => {
    if (!sessionCookie) return vscode.window.showWarningMessage('请先登录');

    const folderUris = await vscode.window.showOpenDialog({
      canSelectFiles: false, canSelectFolders: true, canSelectMany: false, openLabel: '选择作为开发根目录的文件夹'
    });
    if (!folderUris || folderUris.length === 0) return;
    const workspacePath = folderUris[0].fsPath;

    let selectedDrafts: any[] = [];
    try {
      const res = await apiFetch('/api/draft');
      const drafts: any = await res.json();
      if (Array.isArray(drafts) && drafts.length > 0) {
        const draftItems = drafts.map((d: any) => ({ label: d.title || d.path, description: d.path, picked: true, path: d.path }));
        const pickedDrafts = await vscode.window.showQuickPick(draftItems, { canPickMany: true, placeHolder: '选择要下载到本地的草稿' });
        if (pickedDrafts) selectedDrafts = pickedDrafts;
      }
    } catch (e: any) { return vscode.window.showErrorMessage(`获取草稿失败: ${e.message}`); }

    let staticItems: any[] = [];
    try {
      const res = await apiFetch('/api/meta/static-assets');
      const data: any = await res.json();
      if (res.ok) {
        const cssItems = (data.css || []).map((f: any) => ({ label: `[CSS] ${f.name}`, description: f.path, picked: f.name === 'common.css', path: f.path }));
        const jsItems = (data.js || []).filter((f: any) => !f.path.includes('/vendor/')).map((f: any) => ({ label: `[JS] ${f.name}`, description: f.path, picked: f.name === 'core.js', path: f.path }));
        staticItems = [...cssItems, ...jsItems];
      }
    } catch (e: any) {}

    let pickedStatics: any[] | undefined = [];
    if (staticItems.length > 0) {
      pickedStatics = await vscode.window.showQuickPick(staticItems, { canPickMany: true, placeHolder: '选择要下载到本地的静态资源' });
    }

    vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: "正在构建本地开发环境...", cancellable: false
    }, async (progress) => {
      const ensureDir = (dir: string) => { if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true }); };
      const draftsDir = path.join(workspacePath, 'drafts');
      const cssDir = path.join(workspacePath, 'css');
      const jsDir = path.join(workspacePath, 'js');
      const vscodeDir = path.join(workspacePath, '.vscode');
      [draftsDir, cssDir, jsDir, vscodeDir].forEach(ensureDir);

      const settingsPath = path.join(vscodeDir, 'settings.json');
      let settingsJson: any = {
        "files.readonlyInclude": { "css/**": true, "js/**": true },
        "editor.formatOnSave": true,
        "facesworld.apiHost": API_HOST
      };
      if (fs.existsSync(settingsPath)) {
        try {
          const existing = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
          settingsJson = Object.assign(existing, settingsJson);
          settingsJson["files.readonlyInclude"] = Object.assign(existing["files.readonlyInclude"] || {}, { "css/**": true, "js/**": true });
        } catch (e) {}
      }
      fs.writeFileSync(settingsPath, JSON.stringify(settingsJson, null, 2), 'utf-8');

      if (selectedDrafts.length > 0) {
        progress.report({ message: '下载云端草稿...' });
        for (const d of selectedDrafts) {
          try {
            const res = await apiFetch(`/api/page/content?path=${encodeURIComponent(d.path)}`);
            const data: any = await res.json();
            if (res.ok && data.content) fs.writeFileSync(path.join(draftsDir, path.basename(d.path)), data.content, 'utf-8');
          } catch (e) {}
        }
      }
      if (pickedStatics && pickedStatics.length > 0) {
        progress.report({ message: '下载静态资源...' });
        for (const s of pickedStatics) {
          try {
            const res = await fetch(`${API_HOST}${s.path}`);
            if (res.ok) fs.writeFileSync(path.join(workspacePath, s.path.replace(/^\//, '')), await res.text(), 'utf-8');
          } catch (e) {}
        }
      }
      vscode.window.showInformationMessage(`本地开发目录已创建成功！`);
      const action = await vscode.window.showInformationMessage('是否要在当前窗口打开该目录？', '打开', '取消');
      if (action === '打开') vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(workspacePath), { forceNewWindow: true });
    });
  });

  // ==========================================
  // 6. 检查并拉取云端更新
  // ==========================================
  let checkUpdatesCmd = vscode.commands.registerCommand('facesworld.checkUpdates', async () => {
    if (!sessionCookie) return vscode.window.showWarningMessage('请先登录');
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) return vscode.window.showErrorMessage('请先打开一个本地开发目录');
    const workspacePath = workspaceFolders[0].uri.fsPath;

    try {
      vscode.window.setStatusBarMessage('正在检查云端更新...', 3000);
      const updates: any[] = [];

      const resDrafts = await apiFetch('/api/draft');
      const cloudDrafts: any = await resDrafts.json();
      if (Array.isArray(cloudDrafts)) {
        for (const d of cloudDrafts) {
          const fileName = path.basename(d.path);
          const localPath = path.join(workspacePath, 'drafts', fileName);
          if (!fs.existsSync(localPath)) {
            updates.push({ label: `[草稿] ${fileName}`, description: '本地不存在', picked: true, path: d.path, isDraft: true });
          } else {
            const cloudTime = new Date(d.date).getTime();
            const localTime = fs.statSync(localPath).mtime.getTime();
            if (cloudTime > localTime + 60000) {
              updates.push({ label: `[草稿] ${fileName}`, description: '云端有更新', picked: true, path: d.path, isDraft: true });
            }
          }
        }
      }

      const resStatics = await apiFetch('/api/meta/static-assets');
      const cloudStatics: any = await resStatics.json();
      if (resStatics.ok) {
        const allStatics = [...(cloudStatics.css || []), ...(cloudStatics.js || [])].filter((f: any) => !f.path.includes('/vendor/'));
        for (const f of allStatics) {
          const localPath = path.join(workspacePath, f.path.replace(/^\//, ''));
          if (!fs.existsSync(localPath)) {
            updates.push({ label: `[静态] ${f.name}`, description: '本地不存在', picked: true, path: f.path, isDraft: false });
          } else {
            const localContent = fs.readFileSync(localPath);
            const header = `blob ${localContent.length}\0`;
            const store = Buffer.concat([Buffer.from(header), localContent]);
            const localSha = crypto.createHash('sha1').update(store).digest('hex');
            if (localSha !== f.sha) updates.push({ label: `[静态] ${f.name}`, description: '云端有更新', picked: true, path: f.path, isDraft: false });
          }
        }
      }

      if (updates.length === 0) return vscode.window.showInformationMessage('✅ 本地已是最新');
      
      const selected = await vscode.window.showQuickPick(updates, { canPickMany: true, placeHolder: `发现 ${updates.length} 个更新` });
      if (!selected || selected.length === 0) return;

      vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "下载更新中..." }, async () => {
        for (const item of selected) {
          if (item.isDraft) {
            const r = await apiFetch(`/api/page/content?path=${encodeURIComponent(item.path)}`);
            const data: any = await r.json();
            if (r.ok && data.content) fs.writeFileSync(path.join(workspacePath, 'drafts', path.basename(item.path)), data.content, 'utf-8');
          } else {
            const r = await fetch(`${API_HOST}${item.path}`);
            if (r.ok) {
              const localPath = path.join(workspacePath, item.path.replace(/^\//, ''));
              if (!fs.existsSync(path.dirname(localPath))) fs.mkdirSync(path.dirname(localPath), { recursive: true });
              fs.writeFileSync(localPath, await r.text(), 'utf-8');
            }
          }
        }
        vscode.window.showInformationMessage('✅ 更新下载完成！');
      });
    } catch (e: any) { vscode.window.showErrorMessage(`检查更新失败: ${e.message}`); }
  });

  // ==========================================
  // 7. 打开组件库 (Webview)
  // ==========================================
  let openLibraryCmd = vscode.commands.registerCommand('facesworld.openComponentLibrary', () => {
    const editor = vscode.window.activeTextEditor;
    let pageName = '未命名页面';
    
    if (editor) {
      const text = editor.document.getText();
      const titleMatch = text.match(/<title[^>]*>([^<]+)<\/title>/i) || text.match(/<div class="page-title"[^>]*>([^<]+)<\/div>/i);
      if (titleMatch && titleMatch[1]) {
        pageName = titleMatch[1].replace(/ · Face's World维基/g, '').trim();
      } else {
        pageName = editor.document.fileName.split(/[\\/]/).pop()?.replace(/\.html?$/i, '') || '未命名页面';
      }
    }

    const panel = vscode.window.createWebviewPanel(
      'componentLibrary', 'Face\'s World 组件库', vscode.ViewColumn.Beside, { enableScripts: true, retainContextWhenHidden: true }
    );

    panel.webview.html = `
      <!DOCTYPE html>
      <html lang="zh-CN">
      <head>
        <meta charset="UTF-8">
        <style>
          body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background-color: var(--vscode-editor-background); padding: 16px; margin: 0; }
          h2 { font-size: 1.2em; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 6px; margin-top: 24px; color: var(--vscode-textPreformat-foreground); }
          h3 { font-size: 0.95em; color: var(--vscode-descriptionForeground); margin-top: 16px; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 1px; }
          .component-grid { display: flex; flex-wrap: wrap; gap: 8px; }
          .component-item { flex: 1 1 calc(50% - 8px); min-width: 150px; display: flex; flex-direction: column; padding: 8px 12px; background: var(--vscode-editorWidget-background); border: 1px solid var(--vscode-widget-border); border-radius: 4px; cursor: grab; }
          .component-item:hover { background: var(--vscode-list-hoverBackground); }
          .item-row { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
          .item-name { flex: 1; font-size: 0.9em; font-weight: 500; }
          .item-configs { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 8px; align-items: center; }
          .config-group { display: flex; align-items: center; gap: 4px; font-size: 0.8em; }
          select, input[type="text"] { background: var(--vscode-dropdown-background); color: var(--vscode-dropdown-foreground); border: 1px solid var(--vscode-dropdown-border); padding: 2px 4px; border-radius: 2px; font-size: 0.8em; outline: none; }
          input[type="text"] { width: 60px; }
          button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 2px 8px; border-radius: 2px; font-size: 0.8em; cursor: pointer; }
          button:hover { background: var(--vscode-button-hoverBackground); }
        </style>
      </head>
      <body>
        <div style="font-size: 0.85em; opacity: 0.8; margin-bottom: 16px;">
          当前页面识别为：<strong style="color: var(--vscode-textLink-foreground);">${pageName}</strong><br>
          点击“插入”或将组件拖拽至代码中。
        </div>
        <div id="library-container"></div>
        <script>
          const vscode = acquireVsCodeApi();
          const library = ${JSON.stringify(COMPONENT_LIBRARY)};
          const pageName = ${JSON.stringify(pageName)};
          const container = document.getElementById('library-container');
          
          library.forEach(cat => {
            const h2 = document.createElement('h2'); h2.textContent = cat.category; container.appendChild(h2);
            cat.subCategories.forEach(sub => {
              const h3 = document.createElement('h3'); h3.textContent = sub.subCategory; container.appendChild(h3);
              const grid = document.createElement('div'); grid.className = 'component-grid';
              sub.items.forEach(item => {
                const div = document.createElement('div'); div.className = 'component-item'; div.draggable = true;
                let configsHtml = '';
                if (item.options) {
                  item.options.forEach(opt => {
                    if (opt.type === 'select') {
                      configsHtml += '<div class="config-group"><label>' + opt.label + '</label><select data-name="' + opt.name + '">';
                      opt.items.forEach(o => { configsHtml += '<option value="' + o.value + '">' + o.label + '</option>'; });
                      configsHtml += '</select></div>';
                    } else if (opt.type === 'text') {
                      configsHtml += '<div class="config-group"><label>' + opt.label + '</label><input type="text" data-name="' + opt.name + '" placeholder="' + (opt.placeholder||'') + '"></div>';
                    } else if (opt.type === 'checkbox') {
                      configsHtml += '<div class="config-group"><label><input type="checkbox" data-name="' + opt.name + '"> ' + opt.label + '</label></div>';
                    }
                  });
                }
                div.innerHTML = '<div class="item-row"><span class="item-name">' + item.name + '</span><button>插入</button></div><div class="item-configs">' + configsHtml + '</div>';
                function getHtml() {
                  let html = item.template;
                  let displayGrade = '';
                  let cssLevel = '';
                  
                  const levelSelect = div.querySelector('select[data-name="level"]');
                  const rawLevel = levelSelect ? levelSelect.value : '0';
                  const mapToCss = { '0': 'safe', '1': 'low', '2': 'mid', '3': 'high', '4': 'extreme', '5': 'apollyon', 'A': 'safe', 'B': 'low', 'C': 'mid', 'D': 'high', 'E': 'extreme', 'F': 'apollyon', 'I': 'safe', 'II': 'low', 'III': 'mid', 'IV': 'high', 'V': 'extreme', 'VI': 'apollyon', 'habitable': 'habitable', 'aleph': 'aleph', 'deadzone': 'deadzone', 'waiting': 'unknown', 'changing': 'unknown', 'unknown': 'unknown', 'na': 'na' };
                  cssLevel = mapToCss[rawLevel] || 'unknown';
                  const isCorrection = div.querySelector('input[data-name="isCorrection"]')?.checked;
                  if (isCorrection) { displayGrade = '<i>修正</i>'; } 
                  else {
                    displayGrade = rawLevel === 'unknown' ? '?' : (rawLevel === 'na' ? 'N/A' : rawLevel);
                    if (rawLevel === 'habitable') displayGrade = '宜居';
                    if (rawLevel === 'aleph') displayGrade = 'Aleph';
                    if (rawLevel === 'deadzone') displayGrade = '死区';
                    if (rawLevel === 'waiting') displayGrade = '等待分级';
                    if (rawLevel === 'changing') displayGrade = '变化';
                    const hazardInput = div.querySelector('input[data-name="hazard"]');
                    if (hazardInput && hazardInput.value.trim()) {
                      displayGrade += hazardInput.value.replace(/[,，\\s]+/g, '');
                    }
                  }
                  html = html.replace(/{{cssLevel}}/g, cssLevel);
                  html = html.replace(/{{grade}}/g, displayGrade);
                  html = html.replace(/{{name}}/g, pageName);
                  return html;
                }
                div.querySelector('button').addEventListener('click', (e) => { e.stopPropagation(); vscode.postMessage({ command: 'insert', html: getHtml() }); });
                div.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', getHtml()); });
                grid.appendChild(div);
              });
              container.appendChild(grid);
            });
          });
        </script>
      </body>
      </html>
    `;

    panel.webview.onDidReceiveMessage(message => {
      if (message.command === 'insert') {
        const activeEditor = vscode.window.activeTextEditor;
        if (activeEditor) {
          activeEditor.edit(editBuilder => {
            editBuilder.insert(activeEditor.selection.active, '\n' + message.html + '\n');
          });
        }
      }
    });
  });

  // ==========================================
  // 9. 查看历史版本
  // ==========================================
  //
  // 依赖网站侧三个接口：
  //   GET /api/page/history?path=&limit=          提交列表
  //   GET /api/page/revision-content?path=&sha=   某次提交的文件内容
  //   POST /api/page/revert { path, sha }         回滚到某次提交
  //
  // 注意：page-history 的注释写明"仅对正式页面有效"（走 GitHub 文件的
  // commit 历史）。草稿同样存放在 GitHub 仓库，因此也能查到；若服务端
  // 返回错误，这里如实提示，不做猜测。
  let historyCmd = vscode.commands.registerCommand('facesworld.viewHistory', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      vscode.window.showWarningMessage('请先打开一个页面或草稿。');
      return;
    }

    const docUri = editor.document.uri.toString();
    let targetPath = draftPathMap.get(docUri);

    // 本地开发目录里的文件：按 drafts/ 或仓库内相对路径推断
    if (!targetPath && editor.document.uri.scheme === 'file') {
      const rel = vscode.workspace.asRelativePath(editor.document.uri, false).replace(/\\/g, '/');
      if (/\.html?$/i.test(rel)) targetPath = '/' + rel.replace(/^\/+/, '');
    }

    if (!targetPath) {
      vscode.window.showWarningMessage('无法确定该文件的云端路径。请通过「打开云端草稿」进入。');
      return;
    }

    let commits: any[] = [];
    try {
      const res = await apiFetch(
        `/api/page/history?path=${encodeURIComponent(targetPath)}&limit=30`,
      );
      const data: any = await res.json();
      if (!res.ok) {
        vscode.window.showErrorMessage(`获取历史失败：${data.error || res.status}`);
        return;
      }
      // 服务端 /api/page/history 返回的是 { path, revisions: [...] }。
      // 这里原先找 data.commits || data.history，两个字段名都不存在，
      // 于是 commits 恒为空 —— "查看历史版本"永远提示"还没有历史版本"。
      //
      // 保留对其它两种形态的兼容（数组直返 / commits），是为了万一
      // 服务端将来改了结构也不至于再次静默失效；但 revisions 必须排在
      // 第一个，它是当前真正的契约。
      commits = Array.isArray(data)
        ? data
        : data.revisions || data.commits || data.history || [];
    } catch (e: any) {
      vscode.window.showErrorMessage(`获取历史失败：${e.message}`);
      return;
    }

    if (commits.length === 0) {
      vscode.window.showInformationMessage('这个文件还没有历史版本。');
      return;
    }

    const items = commits.map((c: any) => ({
      label: `$(git-commit) ${c.shortSha || (c.sha || '').slice(0, 7)}`,
      // 服务端的字段名是 committedAt / action / user，不是 date / message。
      // 这里同时兼容两套：服务端换名字时不至于又变成一片空白。
      description: c.committedAt || c.date || '',
      detail: [c.action, c.user || c.authorName].filter(Boolean).join(' · ') || c.message || '',
      sha: c.sha,
      commit: c,
    }));

    const picked = await vscode.window.showQuickPick(items, {
      placeHolder: `${targetPath} 的历史版本（共 ${commits.length} 个）`,
      matchOnDetail: true,
    });
    if (!picked) return;

    // 拉取该版本内容并以只读方式打开，便于与当前文件对比
    try {
      const res = await apiFetch(
        `/api/page/revision-content?path=${encodeURIComponent(targetPath)}` +
          `&sha=${encodeURIComponent(picked.sha)}`,
      );
      const data: any = await res.json();
      if (!res.ok || typeof data.content !== 'string') {
        vscode.window.showErrorMessage(`读取该版本失败：${data.error || res.status}`);
        return;
      }

      const shortSha = (picked.sha || '').slice(0, 7);
      const tmpName = path.basename(targetPath).replace(/\.html?$/i, '');
      const doc = await vscode.workspace.openTextDocument({
        content: data.content,
        language: 'html',
      });
      await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.Beside,
        preview: true,
      });
      vscode.window.setStatusBarMessage(
        `已打开历史版本 ${shortSha}（${tmpName}），此文件为只读快照，保存不会写回云端。`,
        5000,
      );
    } catch (e: any) {
      vscode.window.showErrorMessage(`读取该版本失败：${e.message}`);
    }
  });

  // ==========================================
  // 10. 监听保存，自动上传本地图片
  // ==========================================

  // 按文档分别记录"正在上传"，而不是一个全局布尔量。
  // 全局标志的问题：同时保存两个文件时，后一个会被前一个的标志挡住，
  // 导致部分图片漏传；反过来也可能因为重入而重复上传。
  const uploadingDocs = new Set<string>();

  // 图片扩展名 → MIME
  const IMG_MIME: Record<string, string> = {
    png: 'png',
    jpg: 'jpeg',
    jpeg: 'jpeg',
    gif: 'gif',
    webp: 'webp',
    svg: 'svg+xml',
  };

  const onSaveListener = vscode.workspace.onDidSaveTextDocument(async (doc) => {
    if (doc.languageId !== 'html') return;

    const docKey = doc.uri.toString();
    if (uploadingDocs.has(docKey)) return;

    const text = doc.getText();
    // 只匹配相对路径的图片引用（http(s) 与 / 开头的不处理）
    const imgRegex = /(src|href)=["'](?!https?:\/\/|\/)([^"']+\.(?:png|jpe?g|gif|webp|svg))["']/gi;

    // 收集需要上传的引用，记录它们在原文中的精确位置。
    // 不用 String.replace 是因为：同一张图可能被引用多次，
    // replace 会把所有同名片段一起换掉，甚至误伤正文里的其他文字。
    const tasks: { start: number; end: number; attr: string; relPath: string; absPath: string }[] = [];
    let m: RegExpExecArray | null;
    while ((m = imgRegex.exec(text)) !== null) {
      const absPath = path.resolve(path.dirname(doc.uri.fsPath), m[2]);
      if (!fs.existsSync(absPath)) continue;
      tasks.push({
        start: m.index,
        end: m.index + m[0].length,
        attr: m[1],
        relPath: m[2],
        absPath,
      });
    }

    if (tasks.length === 0) return;

    uploadingDocs.add(docKey);
    try {
      // 逐个上传，收集替换结果
      const replacements: { start: number; end: number; text: string }[] = [];

      for (const t of tasks) {
        const fileName = path.basename(t.absPath);
        vscode.window.setStatusBarMessage(`正在上传图片: ${fileName}...`, 3000);

        try {
          const base64 = fs.readFileSync(t.absPath).toString('base64');
          const ext = path.extname(t.absPath).replace('.', '').toLowerCase();
          const mime = IMG_MIME[ext] || 'png';

          const res = await apiFetch('/api/page/local--files', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: fileName,
              image: `data:image/${mime};base64,${base64}`,
              // author 语义是"上传者用户名"，不是"原创"二字。
              // 网站侧展示为「作者：xxx」，传 '原创' 会显示成「作者：原创」。
              license_meta: JSON.stringify({
                author: currentUsername || '',
                license: 'CC BY-SA 4.0',
              }),
            }),
          });

          const data: any = await res.json();
          if (!res.ok || !data.success) {
            vscode.window.showErrorMessage(`图片上传失败: ${data.error || '未知错误'}`);
            continue;
          }

          // API 返回的 url 可能已带前导 /，统一成一个
          const rawUrl: string = data.url || `local--files/${fileName}`;
          const url = '/' + rawUrl.replace(/^\/+/, '');

          replacements.push({
            start: t.start,
            end: t.end,
            text: `${t.attr}="${url}"`,
          });
          vscode.window.showInformationMessage(`图片 ${fileName} 上传成功`);
        } catch (e: any) {
          vscode.window.showErrorMessage(`上传图片出错: ${e.message}`);
        }
      }

      if (replacements.length === 0) return;

      // 从后往前替换，避免前面的改动影响后面的偏移量
      const edit = new vscode.WorkspaceEdit();
      for (const r of replacements.sort((a, b) => b.start - a.start)) {
        edit.replace(
          doc.uri,
          new vscode.Range(doc.positionAt(r.start), doc.positionAt(r.end)),
          r.text,
        );
      }
      await vscode.workspace.applyEdit(edit);
      // 用标志避免保存又触发本监听（applyEdit 不落盘，这里显式存一次）
      await doc.save();
    } finally {
      uploadingDocs.delete(docKey);
    }
  });

  // ==========================================
  // 9. 文档关闭时清理关联状态
  // ==========================================
  //
  // 三个 Map 都以 docUri 为 key，但从未删除。长时间使用（反复打开草稿）
  // 会持续堆积；更麻烦的是 originalContentMap 留着旧快照，同一个 URI
  // 再次打开时可能拿旧快照做骨架校验，得出错误的"骨架被修改"结论。
  const onCloseListener = vscode.workspace.onDidCloseTextDocument((doc) => {
    const key = doc.uri.toString();
    draftPathMap.delete(key);
    isFragmentModeMap.delete(key);
    originalContentMap.delete(key);
  });

  context.subscriptions.push(
    loginCmd,
    newDraftCmd,
    openDraftCmd,
    saveCmd,
    changeListener,
    initLocalWorkspaceCmd,
    checkUpdatesCmd,
    historyCmd,
    openLibraryCmd,
    onSaveListener,
    onCloseListener,
  );
}

export function deactivate() {}