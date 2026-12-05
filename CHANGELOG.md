# Change Log

All notable changes to the "facesworld-editor" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [0.0.4]

**这是一次补发。** 0.0.3 发布之后、这一版之前，源码里进了三个 P0 修复，
但 `out/` 一直没重新编译，所以 0.0.3 的安装包里**一个修复都没有**。
`check-build` 当时是红的，`check-vsix` 却是绿的 —— 因为它把 vsix 与
同样过期的 `out/` 相比，比错了对象。

### Fixed

- **SCRIPT 区段无法保存。** 此前打开带 `<!-- SCRIPT_START/END -->` 的页面时，
  快照不认这个区段，保存会把整段脚本当成不存在而抹掉。
- **`apiHost` 可被用来劫持会话 Cookie。** 该设置决定 Cookie 发往哪个主机。
  现在只接受 `https://`，`http://` 仅限本机回环；其余协议一律回退默认值并提示。
  同时在 `package.json` 里把它收成 `machine` + `restricted`，工作区设置不能再覆盖它。
- **维护期 503 被当成保存成功。** 站点维护时接口返回 503，原实现把它当成
  "空数据"继续走保存流程，用户看到的是"已保存"而内容其实没上去。

### Changed

- API 路径跟随站点重构（`functions/api/` 按域分组），旧路径零残留。

### Tooling

- `check-vsix.mjs` 重写：**现场编译源码到临时目录**，再与包里的产物逐字节比对，
  不再比较 mtime、也不再拿 `out/` 当参照物。三个 P0 修复各有一条具名断言，
  任何一条从包里消失都会单独报出来。
- `package.json` 增加 `pretest`，`npm test` 不可能再在过期产物上通过。

## [0.0.3]

### Fixed

- **保存到云端恢复可用**。此前判定「区段写入 / 整篇写入」依赖一个已被
  站点废弃的 `show_frame` 字段，取不到值时恒等为 true，导致永远走整篇
  覆盖；而服务端对带骨架标记的草稿明确拒绝整篇写入。现在改用接口直接
  返回的 `hasStyleBoundary` / `hasEditBoundary`。
- **「检查云端更新」不再永远报告有更新**。`/api/meta/static-assets` 现在返回
  每个文件的 git blob `sha`，与扩展本地计算的哈希一致，可以真正比对。
- **「查看历史版本」不再永远提示没有历史**。服务端返回的字段是
  `revisions`（`committedAt` / `action` / `user`），此前读的是
  `commits` / `history` 和 `date` / `message`，全部落空。
- **代码片段真正生效**。`snippets/` 目录此前被打进安装包却没有在
  `package.json` 里注册，等于白占体积。

### Added

- `check-build.mjs`：打包前自检。校验编译产物比源码新、`apiFetch` 不自我
  调用、契约字段与站点接口对齐、命令声明与注册一一对应。0.0.2 的致命
  缺陷（产物与源码脱节）由这套检查拦住。

## [0.0.2]

### Fixed

- `apiFetch` 内部误调用自身导致无限递归。该版本已发布，但产物是坏的：
  所有云端操作在调用瞬间栈溢出。源码在 0.0.3 之前就已修正，只是没有
  重新打包 —— 这正是 0.0.3 引入 `check-build.mjs` 的原因。

## [0.0.1]

- Initial release
