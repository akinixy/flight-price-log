# 参与开发

## 环境

- Node.js 18 以上（CI 使用 22）。
- Edge 或 Chrome，用于运行浏览器测试页；也可以用 `EDGE_PATH` / `CHROME_PATH` 指定路径。

项目没有 `package.json`，不需要 `npm install`，也没有构建步骤。

## 提交流程

1. 从 `main` 拉分支，改动尽量聚焦在一个主题上。
2. 运行全量测试：

   ```bash
   node tools/run-all-tests.js
   ```

3. 提交信息使用 Conventional Commits：`feat:`、`fix:`、`docs:`、`chore:`，可带作用域，例如 `feat(popup): ...`。
4. 发 PR 时说明改了什么、为什么改，以及本地验证方式；不需要附截图，除非涉及界面变化。

## 硬性约束

这些是这个项目的边界，改动前请先确认必要性：

- 只申请 `storage` 权限，不声明 `host_permissions`；扩展本身不发起任何网络请求，不做后台轮询、通知或远程同步。新增权限或网络调用属于范围变更，需要先讨论。
- 内容脚本只匹配 `https://flights.ctrip.com/online/list/*`。
- 所有数据只写入 `chrome.storage.local`，键为 `ctripRoutes`、`ctripDeleted`、`ctripClearedAt`、`ctripSettings`。
- 不使用框架、转译或第三方依赖；界面与注释使用中文，价格一律显示人民币。

## 测试与文档

- Node 测试在 `test/*.test.js`，浏览器测试页在 `test/pages/`；改数据形状或备份格式时同步更新对应测试。
- 改弹窗或仪表盘结构时同步 `test/pages/test-popup.html`、`test/pages/test-dashboard.html`。
- 面向用户的改动请更新 `CHANGELOG.md` 的「未发布」条目。

更多架构与发布说明见 [CLAUDE.md](CLAUDE.md) 与 [README.md](README.md)。
