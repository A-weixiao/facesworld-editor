# Face's World VS Code 插件

Face's World 维基的官方 VS Code 扩展。允许作者直接在 VS Code 中拉取、编辑并保存云端草稿。

## 功能

- **登录账号** — 会话保存在 VS Code 的 SecretStorage（系统密钥链），不落明文
- **新建云端草稿** — 填文件名与标题，服务端生成带标记的骨架并直接打开
- **打开云端草稿** — 从你的草稿列表中选择，在编辑器里打开
- **`Ctrl+S` 保存到云端** — 非草稿文件会正常保存到本地，不拦截
- **保存前确认** — 显示 `+N / -M` 行改动摘要，可先看差异再决定是否上传（可关闭）
- **骨架锁定** — 只能编辑 `<!-- EDIT_START -->` 与 `<!-- STYLE_START -->` 标记之间的内容；改动标记外的结构会被撤销并提示
- **本地开发目录** — 一键创建 `drafts/` + `css/` + `js/` 目录，并写入只读规则
- **检查云端更新** — 对比草稿时间戳与静态资源 sha，按需下载
- **组件库** — 侧边栏面板，点选或拖拽插入评级卡等组件
- **图片自动上传** — 保存 HTML 时，把相对路径引用的本地图片上传并改写为站内地址
- **查看历史版本** — 浏览提交历史，以只读快照打开任意版本

## 使用方式

1. `Ctrl+Shift+P` → `Face's World: 登录账号`
2. `Ctrl+Shift+P` → `Face's World: 新建云端草稿` 或 `打开云端草稿`
3. 编辑标记区域内的内容，`Ctrl+S` 同步到云端

## ⚠️ 注意事项

**`Ctrl+S` 会直接覆盖云端内容。** 保存前请注意：

- 默认会弹出改动摘要（`+N / -M` 行）让你确认，可选「查看差异」
- 如果页面已被他人修改，保存会返回 409 冲突并被拒绝
- 骨架校验会阻止对标记外区域的改动，但**标记内的内容会被直接覆盖**
- 嫌确认弹窗烦可以关闭：设置里搜 `facesworld.confirmBeforeSave`

**不是草稿的 HTML 文件**按 `Ctrl+S` 会走 VS Code 的普通保存，不会上传。

## 配置项

| 配置 | 默认值 | 说明 |
|---|---|---|
| `facesworld.apiHost` | `https://facesworld.gn0.cc` | API 地址，仅指向本地或预览环境时需要改 |
| `facesworld.confirmBeforeSave` | `true` | 上传前显示改动摘要并要求确认 |

## 开发

```bash
npm install
npm run compile      # 编译 TS 到 out/
npm run watch        # 监听编译
npm run lint         # ESLint
```

按 `F5` 启动扩展开发宿主窗口进行调试。

### 目录结构

```
src/
  extension.ts   命令注册、网络请求、骨架校验、图片上传
  components.ts  组件库数据（模板 + 可配置项）
snippets/        代码片段
```

### 网络层约定

所有 API 调用走 `apiFetch()`，它负责：

- 15 秒超时（`AbortController`），避免命令无限挂起
- 自动附带会话 Cookie
- 401 时提示重新登录

新增接口请一律使用 `apiFetch`，不要直接 `fetch`。唯一的例外是下载静态资源（`/css/*`、`/js/*`）——那些不需要会话，直接 `fetch` 更省一次 Cookie 解析。

## 已知限制

- 骨架校验依赖 `STYLE` / `EDIT` 标记，页面若没有这对标记，改动会被全文比对
- `查看历史版本` 依赖 `/api/page/history`，草稿与正式页面都可查（两者都在 GitHub 仓库）
- 图片上传的 `author` 字段取自当前登录用户名
