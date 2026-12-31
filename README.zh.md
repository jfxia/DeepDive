<p align="center">
  <img src="assets/market-icon.png" alt="DeepDive logo" width="128">
</p>

<h1 align="center">DeepDive</h1>

<p align="center"><a href="README.md">English</a> | 简体中文</p>

**一次工具调用，完成整段桌面流程。**

DeepDive 是 DeepSeek Harness 的桌面操作插件。它让智能体在一次工具调用中完成窗口读取、控件查找、点击或输入、等待界面响应、核对结果并返回证据，而不是每点一次就回到模型另起一轮。

它提供两个工具：

- **`deepdive_run`**：执行已经确定的步骤序列。
- **`deepdive_pilot`**：目标明确但路径不确定时，在步数、时间和模型调用预算内自行观察、决策和行动。

> 需要 DSH `^0.4.0-rc.1`、已启用的 Computer Use provider，以及直接暴露 `cua_run_code` 的会话工具根。

## 设计目标

- **一次外层调用，而不是一次点击一次调用。** 点击、填写、等待和核对留在同一项工作流里。外层模型只发一次请求，拿到一个紧凑结果；可预测的流程不需要在步骤之间再等一次模型。
- **优先使用界面自己的控件。** 优先走 UI Automation，而不是模拟鼠标和键盘；只有辅助功能树里找不到点击目标时才使用 OCR。
- **有边界，也能解释。** 每项工作流都有截止时间和预算。失败时会指出步骤、动作和已完成的步骤；不确定的输入不会自动重放。
- **交付证据，不只报“完成”。** 结果包含步骤账本、耗时、最终观察或截图，以及足够判断下一步的失败上下文。

## 能做什么

| 场景 | DeepDive 做什么 |
|---|---|
| 填写并提交表单 | 点击控件、设置或输入文本、核验内容、保存并读回结果 |
| 操作应用界面 | 使用按钮、菜单、对话框、标签页和键盘快捷键 |
| 等待界面稳定 | 轮询文本或控件、确认状态，或等待辅助功能树停止变化 |
| 跨窗口、跨应用操作 | 固定多个命名窗口，并按步骤切换 |
| 点击辅助功能没有覆盖的文字 | 在 Windows 上回退到 OCR，点击匹配的文字 |
| 不知道具体路径 | 给 `deepdive_pilot` 一个目标和严格限制，由它观察、决策、行动并重复 |

`deepdive_run` 支持八种操作：`observe`、`click`、`fill`、`press`、`wait`、`expect`、`scroll`、`screenshot`。`deepdive_pilot` 使用同一套操作。

## 安装

- **DSH 插件市场：** 打开插件市场，搜索 **DeepDive** 并直接安装。
- **DSH Desktop：** 打开 **Plugins → Add plugin**，提供 `https://github.com/jfxia/DeepDive`。
- **CLI：** 运行 `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive`。
- **Tarball：** 从 [最新 Release](https://github.com/jfxia/DeepDive/releases) 下载，再通过相同界面或 CLI 添加。

没有运行时依赖，也没有安装脚本。安装插件不会改变 CUA 授权或 profile 权限。

## 使用

安装后，用自然语言提出桌面任务即可。没有单独的页面或按钮需要打开；智能体会选择 DeepDive 并编写调用。

例如：

- “在已打开的发票表单里填写客户名称和金额，保存后读回确认信息。”
- “把两个测试窗口的计数各加一，然后告诉我最终数字。”
- “用 Photoshop 打开这个文件夹，执行准备好的编辑，并报告哪些文件失败。”

步骤已知时用 `deepdive_run`；目标清楚但路径不确定时用 `deepdive_pilot`，交给它 `goal`、`app` 以及 `maxSteps`、`maxModelCalls`、`timeoutMs` 等限制。

一次声明式调用如下：

```json
{
  "description": "递增并保存表单",
  "app": "MSEdge",
  "window": "DeepDive Fixture",
  "steps": [
    { "op": "click", "target": { "role": "Button", "name": "Increment" } },
    { "op": "fill", "target": { "role": "Edit", "name": "Name" }, "text": "Ada Lovelace" },
    { "op": "click", "target": { "role": "Button", "name": "Save" } },
    { "op": "expect", "until": { "regex": "Saved Ada Lovelace" } }
  ]
}
```

模型通常根据请求自动编写这个调用。参数细节见 [技术参考](docs/REFERENCE.zh.md)。

## 会得到什么

每次调用返回一份紧凑报告：

- 完成行，包含总耗时、引擎耗时和步骤数。
- 实际执行的步骤，包括点击或输入的内容，以及每步耗时。
- 可选的最终文本或截图证据。
- 失败时给出失败步骤、错误码、已完成步骤、附近控件和计时。DeepDive 不会静默重试不确定的动作。

在本地测试页基准中，七步表单流程在一次调用内完成，工具执行耗时约 3.4 秒；更大的节省是模型不需要为每次点击单独等一个回合。具体数字和适用边界见 [BENCHMARK.md](docs/BENCHMARK.md)。

## 实战

DeepDive 曾作为桌面入口，参与 Photoshop 清理 100 张图片水印的流程：启动 Photoshop、处理暴露出来的控件，并观察批处理；由于 Photoshop 几乎没有可用的控件树，少数步骤使用了原始 `cua_run_code`。像素由 Photoshop 的 Content-Aware Fill 修改，而不是用模拟鼠标笔画。完整经过见[案例](docs/CASE_STUDY.zh.md)，可复用的[skill](examples/deepdive-photoshop-image-edit/SKILL.md)也已打包。

## 安全

- DeepDive 沿用现有的 CUA 应用同意、系统输入审批、会话锁和沙箱，不新增自己的授权体系。
- 不要用 `fill` 填写密码或机密：输入可能出现在步骤摘要和会话日志中。
- `deepdive_pilot` 会把窗口观察和最近的 pilot 历史发送给当前配置的 DSH 模型路由。
- 超时或结果不确定的动作会被报告，不会自动重试；完整说明见[技术参考](docs/REFERENCE.zh.md)。

## 了解更多

- [技术参考](docs/REFERENCE.zh.md)：工具参数、步骤语义、超时、OCR、错误码、开发与验证。
- [基准与实机验证](docs/BENCHMARK.md)
- [Photoshop 实战案例](docs/CASE_STUDY.zh.md)
- [Release Notes](https://github.com/jfxia/DeepDive/releases)
- [插件市场提交记录](marketplace/SUBMISSION.md)
- [English](README.md)

DeepDive 使用 [MIT 许可证](LICENSE)。测试所用 DSH 运行时：`0.4.0-rc.1`。
