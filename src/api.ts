import * as vscode from 'vscode';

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
  if (!value) {
    return DEFAULT_API_HOST;
  }

  if (/^https:\/\/[^\s]+$/i.test(value)) {
    return value;
  }
  // 本机 http 用于对接本地 wrangler pages dev
  if (/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(value)) {
    return value;
  }

  // 不合法：提示一次，回退默认值，绝不把 Cookie 发出去
  vscode.window.showWarningMessage(
    `facesworld.apiHost 的值不被接受（${value}）。只允许 https:// 或本机 http://，已回退到默认地址。`,
  );
  return DEFAULT_API_HOST;
}

export const API_HOST = resolveApiHost();
export const SID_KEY = 'facesworld.sid';

// sessionCookie 是模块级可变状态。拆到本模块后只能经这两个函数读写——
// 在外部直接赋值只会改到一个副本上，登录状态会静默失效。
let sessionCookie = '';

export function getSessionCookie(): string {
  return sessionCookie;
}

export function setSessionCookie(value: string): void {
  sessionCookie = value;
}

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
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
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
        if (a === '去登录') {
          vscode.commands.executeCommand('facesworld.login');
        }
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
