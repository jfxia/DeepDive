# DeepDive + Photoshop 操作手册

本手册记录已在 Windows + Adobe Photoshop 2020 上实测成功的操作方式与坑点。主流程见上级 `SKILL.md`。

## 1. DeepDive 启动 Photoshop

先加载 `computer-use` skill，再使用 DeepDive 工具。用 `cua.findApps("Photoshop")` 或 `cua.listApps()` 取真实应用 ID，不要猜测安装路径。

```json
{
  "description": "Launch Photoshop with DeepDive",
  "app": "{从 findApps 返回的 Photoshop ID}",
  "steps": [
    {"op": "wait", "until": {"regex": "Photoshop|Open|Adobe", "stableMs": 700}, "timeoutMs": 30000}
  ],
  "timeoutMs": 45000
}
```

首次启动后，`deepdive_run` 的末尾 observe 有时会报 `STALE_SNAPSHOT` / `READ_FAILED`，因为启动画面切换了窗口。不要重放启动；用 `cua.listApps()` 确认 `Photoshop` 已运行，再新建窗口句柄。

Photoshop 的 UIA 树通常只有标题栏，不能靠控件树操作菜单。需要截图或发键时用 `cua_run_code`。每次新 PTC 环境都要重新 `cua.getApp(...)`、`getWindows()`、`getWindow(...)`。

## 2. 通过文件对话框运行工作区 JSX

批量运行器本身会 `app.open()` 图片，因此只需让 Photoshop 打开生成好的 `photoshop_run.jsx`。

1. 对 Photoshop 主窗口调用 `getScreenshot()`，确认已过启动画面。
2. `await psWindow.pressKey("o", ["ctrl"])`。若首页未响应，先等待并重新截图；仍不响应时，可对截图中可见的“打开”按钮做窗口定向点击。注意“新建”按钮在它上方，别点错。
3. 新的对话框标题为“打开”。读取它的 accessibility tree，找到“文件名” Edit；它的元素 ID 每次都会变，不能复用旧 ID。
4. `setValue(editId, "D:\\...\\photoshop_run.jsx")`，再对对话框 `pressKey("Enter")`。
5. 如果弹出标题为 `Adobe Photoshop` 的安全确认，树中会出现：即将运行某 JSX、`Button "是(Y)" automationId="10"`。只有用户已经要求或同意运行脚本后才 `invoke` 这个按钮；否则选择“否”或询问用户。
6. 脚本运行期间 UI 线程被占用，不要向 Photoshop 发键。通过 `getWindows()` 标题估算进度，用文件系统轮询输出文件数量。ExtendScript 的日志可能直到脚本关闭文件才完整落盘。

示意代码（元素 ID 必须从当次树中正则提取）：

```js
const live = await cua.listApps();
const app = await cua.getApp(live.find(a => a.displayName.toLowerCase().includes("photoshop")).id);
const wins = await app.getWindows();
const win = await app.getWindow(wins[0].windowId);
await win.getScreenshot();
await win.pressKey("o", ["ctrl"]);
// 从新出现的“打开”窗口读取树，setValue 文件名，pressKey Enter。
// 从标题为 Adobe Photoshop 的确认窗口读取树，match Button "是(Y)"，invoke。
```

## 3. JavaScript 自动化要点

### 3.1 Content-Aware Fill ActionManager

```js
var d = new ActionDescriptor();
d.putEnumerated(charIDToTypeID("Usng"), charIDToTypeID("FlCn"), stringIDToTypeID("contentAware"));
d.putUnitDouble(charIDToTypeID("Opct"), charIDToTypeID("#Prc"), 100);
d.putEnumerated(charIDToTypeID("Md  "), charIDToTypeID("BlnM"), charIDToTypeID("Nrml"));
d.putBoolean(stringIDToTypeID("colorAdaptation"), true);
executeAction(charIDToTypeID("Fl  "), d, DialogModes.NO);
```

`app.displayDialogs = DialogModes.NO`；`app.preferences.rulerUnits = Units.PIXELS`。结束后在 `finally` 恢复原设置。

### 3.2 选区

单矩形：

```js
doc.selection.select([[x1,y1],[x2,y1],[x2,y2],[x1,y2]], SelectionType.REPLACE, 0, false);
```

多矩形并集：第一个用 `SelectionType.REPLACE`，后续用 `SelectionType.EXTEND`。右、下坐标实测为排他边界；例如 `[880,1309,994,1364]` 改动像素最大到 `x=993,y=1363`。

复杂背景上不要整块矩形硬填。先把水印笔画编码成很多小矩形，只填字形覆盖区，能保留字间原始线条和纹理。

### 3.3 保存与关闭

```js
var o = new JPEGSaveOptions();
o.quality = 12;
o.embedColorProfile = true;
o.formatOptions = FormatOptions.STANDARDBASELINE;
o.matte = MatteType.NONE;
doc.saveAs(outFile, o, true, Extension.LOWERCASE);
doc.close(SaveOptions.DONOTSAVECHANGES);
```

对工作区内的 ASCII 副本修改即可；`copy=true` 的 `saveAs` 写到试验输出目录，不覆盖输入。PNG 用 `PNGSaveOptions`，`compression=6`、`interlaced=false`。

### 3.4 已验证的坑

- 非 ASCII 文件名、空格和引号不要拼进 JSX。用 Python 把原图逐字节复制成 `000.jpg`、`001.png` 等 ASCII 名称，最终用清单映射写回。
- `New-Object -ComObject Photoshop.Application` 对由桌面控制启动的 Photoshop 可能报 `0x80080005`。不要在这上面耗时间，走上述 GUI + JSX 路线。
- 用系统进程参数 `Photoshop.exe -r script.jsx` 未能在已运行实例中触发脚本；打开 JSX 的 GUI 路径实测可靠。
- ExtendScript 没有现代 JS 的便利设施，统一用 `var` 和经典 `for`。`File` 不要依赖 `flush()`。
- `Channel.duplicate(targetDoc)` 的 DOM 调用实测报“要求目标文档在最前”。把二值掩膜分解成矩形并集可稳定替代。
- 用 `ImageFilter.MinFilter` 做形态学开运算会削掉水印小字和细笔画。重复水印掩膜必须保留 raw core，再用 `MaxFilter(3)` 向外膨胀 1–2 像素覆盖抗锯齿及 JPEG 色度渗边；否则会留下白色小点。
- 先写测试输出并用 read_image 看放大图，再跑全量。内容识别填充在复杂人物/花纹上可能“抄”来邻近纹样，产生不理想的笔触；至少逐张看缩略图并放大异常图。不要把未检查的合成纹理说成精修。

## 4. 退出与权限

- 任务完成后，若 Photoshop 空闲且无未保存成品，先尝试 `psWindow.pressKey("F4", ["alt"])`；后台键有时无效，此时读取窗口树根节点，调用 `performAction(rootId, "Window.Close")` 即可正常退出。不要强杀含未保存文档的进程。
- 原图目录在 workspace 外时，写回会被文件沙箱拒绝。这是预期：先把证据链准备好，再用 `pwsh` 的 `sandbox_permissions: "danger-full-access"` 对同一条写回命令申请一次授权。不要把文件复制到别处绕开拒绝。
- 保留 `work/originals` 作为回滚备份；清理 `input_ascii`、试验输出、预览和日志等大体积临时产物，除非用户要求交付这些中间件。
