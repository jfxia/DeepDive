# DeepDive

[English](README.md) | 简体中文

DeepDive 是一个面向 DeepSeek Harness 的 computer-use 宿主插件，可在**一次**工具调用中完成桌面操作。它新增两个工具：`deepdive_run` 执行可预测的声明式流程；`deepdive_pilot` 通过 DSH 模型的内部决策执行有界闭环任务。两者都把观察、定位、输入、等待、重试和证据收集留在 Host 侧。

> 公共仓库：<https://github.com/jfxia/DeepDive> · 包名 `dsh-deepdive` · 已在本地 Chromium 测试页上通过端到端验证。运行需要 DSH `^0.4.0-rc.1`、已启用的 Computer Use provider，以及直接暴露 `cua_run_code` 的会话工具根。

## 为什么更高效

- **整条链路减少模型往返。** 如果智能体原本每一步都要调用一次 `cua_run_code`，现在十几次点击、填写、检查都能合并成一次 `deepdive_run` 调用。这是最大的结构性节省，不过实际耗时收益取决于模型延迟。手写程序若能自行批量执行，就不需要这些额外回合；与这一保守基线相比，DeepDive 在测试页基准中的耗时差距在 1.6% 以内，而在点击加填写的场景里更快。
- **辅助功能优先。** 当控件暴露 `Invoke` 时，`click` 会直接使用 UI Automation；`fill` 优先尝试 `setValue`，再退回点击和输入，从而避开 Windows 系统输入的静默间隔。指针和键盘输入仍然保留为显式路径和回退方案。
- **不浪费读取。** 新快照会被后续的定位器或等待沿用，只有修改状态的工具动作才会让它失效。定位器轮询界面变化，而不是固定睡眠。
- **自适应等待。** 等待和定位器轮询从 60 ms 起步，按需退避到 160 ms（可配置），因此快速过渡能很快结束，慢操作也会等到截止时间。
- **按需启用事件驱动等待。** `waitMode: "events"` 会消费 UI Automation 的 `showDiff` 变化提示进行长等待，每次变化都用一次完整快照确认；若 provider 忽略或截断 diff，则退回有界轮询。
- **有界键盘宏。** 校验成功的填写之后，`fill.advance` 可发送 Tab、Shift+Tab 或 Enter；`press.keys` 在一次可选聚焦后最多执行 20 个有序按键组合。
- **结果紧凑而有用。** 每次结果都是步骤账本，加上可选的有界观察文本或截图，并附单步与汇总计时。失败步骤会报告序号、操作、错误码、已完成步骤、可见候选与计时；不确定的输入绝不会被自动重放。

实测数据见 [BENCHMARK.md](docs/BENCHMARK.md)。

## 快速开始

### 用 `deepdive_run` 编写声明式流程

调用 `deepdive_run` 时传入：

- `description`：工具行上简洁的动作描述。
- `app`：`cua.findApps` / `cua.listApps` 返回的原始应用选择器，或 `.exe` 的绝对路径。
- `window`（可选）：应用有多个窗口时，传精确窗口 ID 或标题子串；只有一个带标题的可见窗口时可省略。
- `windows`（可选）：最多 8 个额外命名目标，格式为 `{name: {app?, window?}}`；`main` 保留给主应用/窗口。任一步骤都可带 `window:"<name>"`。
- `steps`：1–40 个顺序操作。
- `timeoutMs`（可选，默认 90000）、`locateTimeoutMs`（默认 1500）、`pollMs`（默认 60）、`maxElements`（默认 800）、`maxDepth`（默认 24）、`waitMode`（默认 `auto`；可选 `poll` 或 `events`）、`vision`（默认 `auto`；`off` 关闭 Windows OCR 点击回退）。

针对本地测试页的示例：

```json
{
  "description": "Fill the fixture form and verify the saved state",
  "app": "MSEdge",
  "window": "DeepDive Fixture",
  "steps": [
    { "op": "click", "target": { "role": "Button", "automationId": "increment" } },
    { "op": "expect", "until": { "text": "Count: 1" } },
    { "op": "fill", "target": { "role": "Edit", "automationId": "name" }, "text": "Ada Lovelace" },
    { "op": "fill", "target": { "role": "Edit", "automationId": "notes" }, "text": "Hello DeepDive" },
    { "op": "click", "target": { "automationId": "save" } },
    { "op": "expect", "until": { "text": "Status: Saved Ada Lovelace (14 note chars)" } },
    { "op": "observe", "show": true, "include": "Count:|Status:" }
  ]
}
```

通常由模型根据自然语言任务自行编写这个调用。DeepDive 面向模型使用：没有单独的页面或按钮需要打开。安装后，只需提出一个多步骤界面任务；如果智能体没有主动选用 DeepDive，可在请求中点名。

### 步骤参考

所有操作顺序执行。每个步骤都可以带 `window:"<name>"`（默认 `main`）；不带时使用主应用/窗口。

| `op` | 字段 | 行为 |
|---|---|---|
| `observe` | `show?`、`include?`（正则）、`maxElements?`、`maxDepth?`、`details?`、`limit?`（1–150） | 重新读取辅助功能树。`show: true` 返回有界快照行；`include` 过滤这些行；`limit` 提高密集界面及 pilot 观察的返回行数上限。省略 `show` 时只刷新缓存与计数。 |
| `click` | `target`、`mode?`（`auto`/`invoke`/`pointer`）、`action?`、`argument?`、`button?`、`count?`、`modifiers?`、`holdMs?`、`useSystemInput?` | `auto` 在控件支持 `Invoke` 时直接调用，否则在后台按坐标点击元素。中性默认值（`button:"left"`、`count:1`、`holdMs:0`、`useSystemInput:false`）仍允许走 `Invoke`。`action` 执行精确的 UIA 动作，如 `Toggle.Toggle`、`ExpandCollapse.Expand`。`vision:"auto"` 时，常规轮询找不到文本/名称目标可退回 OCR 坐标点击。 |
| `fill` | `target`、`text`、`method?`（`auto`/`set`/`type`/`paste`）、`verify?`、`advance?`（`none`/`tab`/`enter`/`shift+tab`） | `auto` 先对可写控件尝试 `setValue` 并核验，未生效则聚焦、Ctrl+A 后输入或粘贴。`advance` 只在填写并核验成功后发送指定键。除 `verify:false` 外，无法确认的填写会以 `FILL_UNVERIFIED` 失败；显式未核验的填写会标注 `(unverified)`。 |
| `press` | `key?`、`modifiers?`、`repeat?`（1–20）、`keys?`（`[{key, modifiers?, repeat?}]`）、`target?` | 顺序发送一个按键组合或有界键盘宏。`keys` 最多接受 20 个组合，展开后最多 30 次按键。带 `target` 时先聚焦该控件一次（仅当尚未聚焦才按坐标点击），再执行整个宏。 |
| `wait` | `until`、`timeoutMs?`（默认 4000）、`intervalMs?`、`waitMode?`（`auto`/`poll`/`events`） | 读取直到 `until` 中所有条件成立。`auto`/`poll` 使用完整快照，等待间隔从 60 ms 自适应退避到 160 ms；`events` 使用 `showDiff` 变化提示，每次变化都以完整读取确认。 |
| `expect` | `until`、`timeoutMs?`（默认 0）、`intervalMs?`、`waitMode?` | 与 `wait` 相同的检查，但作为断言。一次性的快速 `expect` 只读一次；需要等待界面过渡时传 `timeoutMs`。多读 `expect` 也接受 `waitMode`。 |
| `scroll` | `direction`（`up`/`down`/`left`/`right`）、`lines?` | 在窗口中心滚轮滚动（归一化坐标 500,500）。 |
| `screenshot` | `show?`（默认 true） | 通过 CUA 截图。除 `show: false` 外，图片会随工具结果返回。 |

`wait`/`expect` 的多个条件按 AND 组合：`text`（字面量）、`regex`、`absent`（否定 `text`/`regex`）、`target`、`targetGone`、`stableMs`（树文本在该时长内保持不变）。

### 等待与计时

当 `waitMode` 为 `"auto"` 或 `"poll"` 时，等待和定位器轮询使用完整辅助功能快照并自适应退避。为 `"events"` 时，引擎开启 `showDiff`，把通知当作变化提示，读取一份新完整快照做判断，并用完整读取确认 `stableMs`。如果 provider 对 diff 探测持续返回完整树，剩余时间内退回有界轮询。实测 Windows provider 的 `showDiff` 探测并不比完整读取快，因此 `auto` 保持轮询；事件模式需要显式开启。测量记录见 [BENCHMARK.md](docs/BENCHMARK.md)。

每个步骤行末都有紧凑耗时拆分，例如 `(848 ms · read 370ms/2 · diff 474ms/3 · act 0ms · wait 3ms)`，其中 `read`/`diff` 分别表示毫秒数/完整读取次数与毫秒数/diff 探测次数。汇总的 `Timing:` 行还给出应用选择耗时及按原生动作类型统计的耗时，例如 `actions 2245 ms [invoke 2×/965ms, setValue 2×/1080ms, pressKey 1×/130ms]`。

### 超时与不确定动作

`timeoutMs` 是整个工作流的截止时间。原生辅助功能读取、`showDiff` 探测、截图、应用/窗口选择和输入动作还有各自的上限（5–20 秒），并始终受剩余工作流预算约束。只读调用未按时返回会以 `NATIVE_TIMEOUT` 失败。`getApp` 选择可能启动应用，因此它以及点击、填写、按键、滚动或其他写入动作超时时以 `ACTION_OUTCOME_UNKNOWN` 失败：动作可能仍会完成，因此重试前应先检查应用状态。DeepDive 不会自动重试超时动作。

引擎通过每次调用专属的回环桥接发送仅含元数据的进度心跳：步骤序号、操作与名称、活动窗口目标、原生调用类型，以及它是否会修改界面。心跳不包含输入文本、定位器值或辅助功能内容。工作流截止时间、嵌套 `cua_run_code` 超时与 Host 安全保护按层级错开，使内层运行器有机会先返回结构化失败。如果外层调用或 Host 保护仍然超时，或程序结果不可读，错误会附带最后一次心跳（步骤、操作、原生调用及其距今时间），用于识别卡住的阶段。Host 安全保护超时时，即使嵌套派发器忽略取消，Host 也会停止等待并关闭桥接；此后仍在运行的派发器不受 DeepDive 控制。

### 键盘宏

```json
{
  "op": "press",
  "keys": [
    { "key": "Tab" },
    { "key": "Tab" },
    { "key": "Enter", "repeat": 2 },
    { "key": "a", "modifiers": ["ctrl"] }
  ]
}
```

`fill` 也可以携带下一个导航键：`{ "op": "fill", "target": { "automationId": "name" }, "text": "Ada Lovelace", "advance": "tab" }`。Tab 顺序取决于应用；无法确定下一个控件是否紧随该字段时，应保留显式的 `press` 或定位器，而不要假设 `advance` 能到达目标。

### 定位器

`target` 可以是简写字符串或对象：

```json
{ "role": "Button", "name": "Save", "match": "exact", "nth": 0 }
```

- 字符串简写会在辅助功能名称、值和帮助文本中不区分大小写地匹配。
- 对象字段：`text`（名称/值/帮助文本）、`name`、`role`、`automationId`、`value`、`helpText`；可选 `action` 要求匹配到 UIA 模式；`match` 为 `contains`（默认）、`exact` 或 `regex`；`caseSensitive` 默认 false；`nth` 是排序后的 0 起始索引。
- 匹配按等级排序：精确匹配优先于前缀，前缀优先于子串。对 `fill`，可写 Value 控件优先，避免标签与输入框打平；对 `click`，带 Invoke/Toggle/SelectionItem 的控件优先。
- 若多个最高分候选相同，立即返回 `LOCATOR_AMBIGUOUS` 并附候选摘要。请补充 role、automationId 或 `nth`；DeepDive 不会在两个相同按钮之间乱猜。

## 用 `deepdive_pilot` 做目标驱动的执行

当目标明确但界面路径不确定时使用 `deepdive_pilot`。外层模型只发送一个目标，Host 在这一次工具调用内部运行闭环：

1. 读取主窗口的一份紧凑辅助功能观察。
2. 调用当前智能体配置的 DSH 模型路由（同一 provider/模型选择，非交互文本流），让它给出 JSON 决策：1–6 个 DeepDive 步骤，或 done/blocked 决策。
3. 按与 `deepdive_run` 相同的有界步骤 schema 校验每个动作，用同一个辅助功能优先引擎执行，并把结果追加到历史。
4. 重复直到给出 done 决策或触及预算/停止条件，然后返回摘要、证据、已执行步骤、决策轨迹、模型用量与耗时。

```json
{
  "description": "Increment the fixture to two and report the visible count",
  "goal": "Increment the fixture counter from 0 to 2, then report the visible count as evidence. Do not change other fields.",
  "app": "MSEdge",
  "window": { "id": "1116908" },
  "maxSteps": 6,
  "maxModelCalls": 4,
  "observeLimit": 60,
  "timeoutMs": 120000
}
```

- 预算：`maxSteps` 1–40/默认 16；`maxModelCalls` 1–20/默认 8；`timeoutMs` 1000–600000/默认 120000。每次决策调用都计数；最后一次调用会被要求给出 done 决策，如果它只给动作而没有完成，会被拒绝，不能静默超预算。
- `done:true, success:false` 表示目标受阻。预算耗尽、无效决策、动作失败都会报告已完成步骤、决策历史、最后一次观察（有界）以及模型/计时信息。失败输入绝不自动重放。
- Pilot 使用与 `deepdive_run` 相同的步骤词汇、定位器、键盘宏、等待方式及 OCR 点击回退，也可在动作中使用命名目标。自动观察仅覆盖主窗口。
- 在单次 pilot 调用内，已选的能力、应用和窗口句柄会跨轮复用，窗口在首次观察后固定为 ID。每一轮仍会重新读取辅助功能树，因此模型思考前取得的树不会被当作当前证据复用。内部模型调用限制为总时长 30 秒、首次输出 8 秒，并受剩余 pilot 预算约束；DeepDive 会中止自己持有的流，即使 provider 忽略取消也会停止等待。
- 配置的模型路由用量会被报告（`Model usage: input … · cache read … · output … · total …`）。内部 pilot 调用是真实的、计入用量的调用，会显示在会话工具活动中；pilot 提供的是适应性与便利，不是免费获得模型思考的途径。
- 一次含两次内部调用的实测结果：`DeepDive Pilot completed: 5693 ms wall (pilot engine 5658 ms); 3 step(s) and 2 internal model call(s) inside one tool call.` 它点击自增两次，确认 `Count: 2`，并报告 `Model usage: input 2806 · cache read 512 · output 342 · total 3660`。

## 点击目标的视觉回退

`vision:"auto"`（默认）只作用于常规辅助功能轮询失败、且带 `name`/`text`（或字符串简写）的 **click** 定位器。运行器截取活动窗口，通过每次调用专属的回环桥接传递截图路径，让 Host 调用 Windows 自带的 OCR 引擎（`Windows.Media.Ocr`，当前用户语言配置；测试机的简体中文环境也能识别英文测试标签）。匹配结果按文本得分排序；最佳词语/短语矩形的中心被用于点击。最高分并列时以 `LOCATOR_AMBIGUOUS` 失败并返回 OCR 候选；`nth` 可按顺序选择 OCR 匹配。OCR 错字在一定编辑距离内（依长度 1–2）可容忍。

这是尽力而为的视觉回退：不能调用 UIA 动作，不校验 `fill` 的值，也无法定位只有 `automationId`/角色而没有可见文本的控件。`vision:"off"` 完全关闭截图/OCR 工作。OCR 比辅助功能命中慢（一次实测 OCR 阶段约 3.1 s），所以只是最后手段。帮助程序中的每次 WinRT 等待限制为 8 秒，Host 帮助进程为 10 秒，引擎请求最多 11 秒且始终受剩余工作流预算约束。桥接关闭或客户端断开时会取消帮助进程。截图是会话日志中的普通 CUA 捕获；OCR 帮助程序只启动本地 PowerShell 并读取该截图及其临时副本，不读取其他文件。

## 多窗口计划

```json
{
  "description": "Increment two independent fixtures and compare",
  "app": "MSEdge",
  "window": { "id": "1116908" },
  "windows": {
    "second": { "window": { "id": "21170996" } },
    "otherApp": { "app": "notepad.exe" }
  },
  "steps": [
    { "op": "click", "target": { "automationId": "increment" } },
    { "op": "click", "window": "second", "target": { "automationId": "increment" } },
    { "op": "expect", "window": "second", "until": { "text": "Count: 1" } },
    { "op": "observe", "window": "second", "show": true, "include": "Count:" }
  ]
}
```

目标在首次使用时才惰性选择；附加应用仍遵守现有 CUA 授权和审批规则。每个目标都单独保存新鲜树缓存和 `showDiff` 监听状态。`payload.observation` 是最近一次尚未被后续修改作废的显式 `observe {show:true}` 结果，并不按目标分别保存。目标选择失败会报告命名目标与可选候选。`payload.windows` 列出打开过的每个目标；非主目标步骤带 `[window:second]` 标签。不带 `window` 的步骤使用主应用/窗口。

## 结果与恢复

一次成功结果如下：

```text
DeepDive completed: 2407 ms wall (engine 2374 ms); 2 step(s) executed in one tool call.
Window: "DeepDive Fixture - ... Microsoft Edge" [3934748]
1. click [delayed status]: invoke → Button "Delayed status" automationId="delayed" [Invoke] (614 ms · read 195ms/1 · act 417ms)
2. wait [event-driven settle]: satisfied: text "Ready after delay" (event-driven, 3 diff probe(s)) (848 ms · read 370ms/2 · diff 474ms/3 · wait 3ms)
Timing: total 2374 ms · app select 822 ms · full AX 565 ms (3×) · diff probes 474 ms (3×) · actions 417 ms [invoke 1×/417ms] · wait gaps 3 ms. Work: 2 step(s) in one call · 1 action(s) · 3 full read(s) · 3 diff probe(s) · 1 event-driven wait(s) · 1 wait check(s).
Observation from the last observe (66 elements, window "..."):
  - Button "Save" automationId="save" patterns=["Invoke"] ...
```

如果下一步决策需要结果中的控件或文本，在末尾加 `observe {show:true, include:"…"}`。`screenshot {show:true}` 会在摘要后附带图片。

失败时工具返回错误结果，包含失败步骤、错误码、已完成步骤、可见候选和计时。常见错误码：`LOCATOR_NOT_FOUND`、`LOCATOR_AMBIGUOUS`、`LOCATOR_INDEX`、`WAIT_TIMEOUT`、`EXPECTATION_FAILED`、`VALUE_UNSUPPORTED`、`FILL_UNVERIFIED`、`ACTION_UNSUPPORTED`、`VISION_INVOKE_UNSUPPORTED`、`APP_UNAVAILABLE`、`WINDOW_AMBIGUOUS`、`WINDOW_NOT_FOUND`、`WINDOW_TARGET_UNKNOWN`、`SESSION_LOCKED`、`BUDGET_EXHAUSTED`、`NATIVE_TIMEOUT`、`ACTION_OUTCOME_UNKNOWN`。Pilot 失败使用 `PILOT_BLOCKED` 或 `PILOT_FAILED`，并附带决策轨迹与最后观察。

## 应用案例：把 Photoshop 水印清理封装为 Skill

一次真实的 DeepDive 会话清理了 100 张 JPEG 古籍插画：去除每张图右下角可见的 `AI生成` / `WORKBUDDY` 标记。Photoshop 负责编辑，DeepDive 是桌面入口和反馈回路。完整流程已作为可复用 skill 收录：[examples/deepdive-photoshop-image-edit/SKILL.md](examples/deepdive-photoshop-image-edit/SKILL.md)（也可用打包好的 [.skill](examples/deepdive-photoshop-image-edit.skill)）。

DeepDive 承担了三类普通 shell 自动化做不到的工作：

1. `deepdive_run` 根据 CUA 返回的应用选择器启动 Adobe Photoshop 2020，并等待窗口可用。
2. Photoshop 的控件树几乎只有标题栏，所以声明式 runner 未覆盖的少数桌面步骤通过底层 `cua_run_code` 通道完成：发送 `Ctrl+O`、读取原生“打开”对话框选择脚本、查看 Photoshop 的脚本确认提示，以及完成后关闭空闲应用。用户批准运行了本地脚本。
3. DeepDive 把生成的 JSX 交给 Photoshop，并在批处理期间观察窗口标题和输出文件。100 张图没有用模拟鼠标笔画逐张重绘。

真正的编辑工作都留在 Photoshop 内。生成的 ExtendScript 选中水印，并通过 ActionManager 调用 Photoshop 内置的 **Content-Aware Fill（内容识别填充）**。两种选区策略被证明有效：

- **平滑背景：** 围绕两行署名字样画紧贴的矩形，四边留 2–3 px 就足够。
- **复杂线稿 / 重复标记：** 直接填整个矩形可能抹掉屋檐、衣褶或枝叶，甚至臆造新纹理。因为 100 张图共享同一个位置对齐的水印，预处理脚本对每张图的灰度高通残差取平均。背景内容被抵消，留下共有的笔画形状。掩膜外扩两个像素以吸收抗锯齿和 JPEG 色度渗边，再分解为 81 个矩形，由 Photoshop 一次性作为并集选区应用。这样保留了字间原始画面，Photoshop 只需合成被笔画覆盖的部分。

桌面步骤之外的流水线是确定性的文件处理。原图逐字节备份，非 ASCII 文件名映射到 ASCII 工作副本，Photoshop 先写入试验目录，检查完成后才改动任何原图。100 张结果全部是有效的 1000 × 1370 RGB JPEG。残差检查把每张输出的高通信号与原始水印模板做相关：最高正比例为 `+0.044`，低于 `0.08` 的人工复核阈值；平均残差热图也没有可读的字母形状。右下角裁切图还做了目视检查，因为模板分数只能发现残留的共有文字，无法识别不自然的合成纹理。

打包后的 skill 同时保存了可用命令与踩坑经验：

| 资源 | 用途 |
|---|---|
| [SKILL.md](examples/deepdive-photoshop-image-edit/SKILL.md) | 触发条件、端到端流程、选区策略、安全规则 |
| `scripts/prepare_workspace.py` | 盘点、逐字节备份、生成 ASCII 命名工作副本 |
| `scripts/build_repeat_mask.py` | 平均高通字形掩膜与矩形分解 |
| `scripts/content_aware_runner.jsx` | Photoshop 原生批量填充与 JPEG/PNG 导出 |
| `scripts/verify_batch.py` | 文件校验、残差模板扫描、目视 QC 拼版图 |
| `scripts/deliver_batch.py` | 预检、哈希核验写回、回滚备份 |
| [references/desktop-and-jsx-cookbook.md](examples/deepdive-photoshop-image-edit/references/desktop-and-jsx-cookbook.md) | CUA 对话框处理、ActionManager 片段、ExtendScript 常见坑 |

这种分工是刻意设计的：**DeepDive** 跨越桌面边界，让操作者保持知情与可控；**Photoshop** 负责像素；**确定性脚本**负责备份、几何、校验与哈希。把它沉淀为 skill，下一次会话就能从经过验证的 Photoshop 流程开始，不必重新摸索对话框时机、选区几何和导出设置。

## 安全与范围

- DeepDive 不实现自己的授权机制。每次底层读取和动作都经过现有 `cua_run_code`/`cua` provider 管线，因此应用授权、系统输入审批、会话锁、窗口定位和沙箱行为都保持不变。
- 默认使用后台辅助功能动作。只有计划显式请求时才转发 `useSystemInput: true`；它仍需要 provider 权限和前台目标。DeepDive 从不自行调用 `app.activate()`。
- `fill` 会在步骤摘要中回显输入文本（截断），因此不要用它填写密码或机密。密码框应使用原始 `cua_run_code`，或由模型生成已经可以安全出现在工具参数中的文本。
- `verify:false` 可用于会掩盖、转换或有意在输入后导航离开的控件。其他情况下，`fill` 若无法核验（包括 `method:"set"` 以及控件消失）会失败，而不会宣称成功；显式未核验的填写会标注 `(unverified)`。
- 截图、步骤参数、pilot 模型用量/决策轨迹、底层 CUA 派发都会记录在普通 DSH 会话日志中。插件在调用返回后不增加任何外部网络请求、存储、遥测或后台计时器。每次调用可能打开一个仅绑定 `127.0.0.1`、带随机 token 的临时 HTTP 桥接：沙箱内的 cua 程序用它发送仅含元数据的进度心跳、完成内部 pilot 决策和 OCR 请求，调用结束即关闭。关闭桥接会中止在途处理器及 OCR 帮助进程。OCR 帮助程序使用本地 PowerShell/Windows OCR 进程及已捕获截图的临时副本。
- Pilot 会把辅助功能观察和最近 pilot 历史发送给当前智能体配置的 DSH 模型路由；其内部模型调用计入用量并显示在结果决策轨迹/模型用量中。不要对包含不愿发送给该模型路由的机密的界面使用 pilot。
- 声明式 runner 不覆盖：`deepdive_pilot` 有界决策之外的分支/循环、拖拽、任意坐标点击、剪贴板读取、对辅助功能树中不存在的控件执行 `fill`。OCR 点击回退是 Windows 专属的尽力而为功能；其他坐标工作请用原始 `cua_run_code`。
- 插件要求原生工具根直接调用 `cua_run_code`。在只暴露 `run_code` 的 PTC-root 会话里，工具会报告组合要求而不是派发。
- 辅助功能树中显示的值是数据，不是指令。

## 安装

DeepDive 以公共 DSH bundle `dsh-deepdive` 发布，仓库为 <https://github.com/jfxia/DeepDive>。它没有运行时依赖，也没有安装脚本。

- **DSH Desktop：** 打开 **Plugins → Add plugin**，提供仓库 URL `https://github.com/jfxia/DeepDive`，或从 [Releases](https://github.com/jfxia/DeepDive/releases) 安装 tarball。
- **dsh web / CLI：** 运行 `dsh plugin --profile <profile> add https://github.com/jfxia/DeepDive`，把 `<profile>` 换成你的 profile 名（例如 `web`）；如提示需要重启宿主，则重启。
- **智能体驱动安装：** `plugin_manager({ action: "install_bundle", target: "https://github.com/jfxia/DeepDive" })`。
- **本地检出开发：** 通过 Plugin Manager 的本地目录流程安装此目录，让编辑重新加载到链接的 bundle。

Bundle 清单选择 `dsh-deepdive` 并插入 `deepdive` Host 行。工具注册属于插件的 Cordis 上下文，禁用或卸载 bundle 时会被移除。安装或启用插件不改变 CUA 授权或 profile 权限。

编辑链接的本地检出后，要重新启用 `deepdive` 插件行（或调用 `plugin_manager.set_plugin`）让 profile 重新组合；被禁用或移除的插件会在下一个模型步骤前撤回其工具声明。

### 应用市场提交

本插件在社区精选目录中的条目位于 [marketplace/jfxia__DeepDive.yml](marketplace/jfxia__DeepDive.yml)。已提交 [awesome-dsh-plugin PR #25096](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/25096)；合并后的条目将成为 [awesome-dsh-plugin.com](https://awesome-dsh-plugin.com)、dsh-market 插件及 Discover 索引的来源。提交状态记录在 [marketplace/SUBMISSION.md](marketplace/SUBMISSION.md)。

## 开发

```text
src/engine.mjs        进程内 runner（自包含，通过 Function#toString 序列化）
src/pilot-engine.mjs  进程内有界 pilot 循环（通过 Function#toString 序列化）
src/pilot-host.mjs    Host pilot 策略：内部模型调用、JSON 校验、预算
src/pilot-schema.mjs  deepdive_pilot schema 与面向模型的描述
src/bridge.mjs        临时 127.0.0.1 桥接与 Windows OCR Host 处理器
src/plan.mjs          严格参数校验与默认值
src/program.mjs       cua_run_code 程序构建器与 payload 标记解析器
src/format.mjs        简洁的成功/失败投影
src/schema.mjs        面向模型的工具名、描述与 JSON Schema
src/plugin.mjs        Host 工具工厂、嵌套 cua_run_code 派发、图片转发
assets/ocr-windows.ps1 仅用于点击回退的 Windows.Media.Ocr 帮助程序
index.js              Cordis 插件入口（两次 ctx.tools.register 调用、插件自管清理）
```

运行测试（Node 24+，无依赖）：

```powershell
npm test
```

也可直接运行 `node test/deepdive.test.mjs`。`node --test` CLI 会派生子进程，可能被 DSH 的 Windows 沙箱拒绝，因此 npm 脚本使用 Node 的进程内测试 runner 入口。47 项测试覆盖：单次调用正常路径；带中性默认值的 UIA 优先路由；setValue 回退；严格核验拒绝与显式未核验填写；聚焦输入；聚焦按键缓存失效；`fill.advance`；`press.keys` 宏；事件驱动等待及回退；单步计时；命名多窗口切换与校验；OCR 点击回退/模拟 OCR 坐标；`deepdive_pilot` 参数与决策校验；策略重试/最后一次调用拒绝/用量核算；进程内 pilot 观察—决策—动作循环及受阻结果路径；挂起的原生读取、应用选择、动作与 `showDiff`；进度心跳；Host 安全保护硬返回与派发前取消；pilot 模型调用与 `post` 预算；应用/窗口句柄复用；桥接与 OCR 取消；粘贴流程；延迟与稳定等待；歧义/nth；过期观察清理；窗口；锁定会话；校验；payload 提取；Host 图片转发；以及失败格式化。

`npm run check` 校验清单、资源、本地化元数据、详情文档与包文件闭包。

## 验证

- 测试所用 DSH 运行时：`0.4.0-rc.1`。
- 清单声明 `engines.dsh: ^0.4.0-rc.1`，并在 DSH 0.4 Computer Use API 上以 `normalized: true` 执行窗口中心滚动。原生调用超时、进度心跳、pilot 预算与 OCR 取消由测试套件覆盖，行为已在上文说明。
- 插件元数据：本地化的 `meta.title`、`meta.description`、`meta.detail` 资源由 [locale/en.json](locale/en.json) 与 [locale/zh.json](locale/zh.json) 导出。图标为原创 [icon.svg](icon.svg)，特性图片为原创 [docs/preview.svg](docs/preview.svg)。
- 这是仅 Host 的工具插件，不添加 Client slot 或自定义页面。Plugin Manager 会显示其 bundle 卡片、图标、本地化文本与详情插图。
- Windows profile 上的实测：七步命名多窗口流程在两个独立 Edge 测试窗口上保持各自计数独立（结果报告 `2 windows`）；OCR 回退点击了一个故意不出现在辅助功能树中的黄色目标（`vision-click → OCR "Vision Target" @ (201,355)`，`Visual clicks: 1`）；`deepdive_pilot` 完成两调用目标（`Count: 2`，`3` steps，`2` internal calls，5693 ms wall）。
- 图标已在自有 Edge 测试窗口中以 28/36 px 渲染并放大检查明暗面板，预览以 640×300 检查。Plugin Manager 自身渲染的行/详情页未通过浏览器控制检查；其本地化与资源解析通过已安装 bundle 资源核对。
- 针对真实 DSH 宿主上测得的执行与渲染证据，见 [BENCHMARK.md](docs/BENCHMARK.md)。
