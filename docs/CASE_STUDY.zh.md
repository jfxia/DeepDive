# DeepDive 实战：Photoshop 水印清理

[English](CASE_STUDY.md) · [技术参考](REFERENCE.zh.md) · [README](../README.zh.md)

一次真实的 DeepDive 会话清理了 100 张 JPEG 古籍插画：去除每张图右下角可见的 `AI生成` / `WORKBUDDY` 标记。Photoshop 负责编辑，DeepDive 是桌面入口和反馈回路。完整流程已作为可复用 skill 收录：[examples/deepdive-photoshop-image-edit/SKILL.md](../examples/deepdive-photoshop-image-edit/SKILL.md)（也可用打包好的 [.skill](../examples/deepdive-photoshop-image-edit.skill)）。

DeepDive 承担了三类普通 shell 自动化做不到的工作：

1. `deepdive_run` 根据 CUA 返回的应用选择器启动 Adobe Photoshop 2020，并等待窗口可用。
2. Photoshop 的控件树几乎只有标题栏，所以声明式 runner 未覆盖的少数桌面步骤通过底层 `cua_run_code` 通道完成：发送 `Ctrl+O`、读取原生“打开”对话框选择脚本、查看 Photoshop 的脚本确认提示，以及完成后关闭空闲应用。用户批准运行了本地脚本。
3. DeepDive 把生成的 JSX 交给 Photoshop，并在批处理期间观察窗口标题和输出文件。100 张图没有用模拟鼠标笔画逐张重绘。

真正的编辑工作都留在 Photoshop 内。生成的 ExtendScript 选中水印，并通过 ActionManager 调用 Photoshop 内置的 **Content-Aware Fill（内容识别填充）**。两种选区策略被证明有效：

- **平滑背景：** 围绕两行署名字样画紧贴的矩形，四边留 2–3 px 就足够。
- **复杂线稿 / 重复标记：** 直接填整个矩形可能抹掉屋檐、衣褶或枝叶，甚至臆造新纹理。因为 100 张图共享同一个位置对齐的水印，预处理脚本对每张图的灰度高通残差取平均。背景内容被抵消，留下共有的笔画形状。掩膜外扩两个像素以吸收抗锯齿和 JPEG 色度渗边，再分解为 81 个矩形，由 Photoshop 一次性作为并集选区应用。这样保留了字间原始画面，Photoshop 只需合成被笔画覆盖的部分。

桌面步骤之外的流水线是确定性的文件处理。原图逐字节备份，非 ASCII 文件名映射到 ASCII 工作副本，Photoshop 先写入试验目录，检查完成后才改动任何原图。100 张结果全部是有效的 1000 × 1370 RGB JPEG。残差检查把每张输出的高通信号与原始水印模板做相关：最高正比例为 `+0.044`，低于 `0.08` 的人工复核阈值；平均残差热图也没有可读的字母形状。右下角裁切图还做了目视检查，因为模板分数只能发现残留的共有文字，无法识别不自然的合成纹理。

## 打包后的 skill

该 skill 同时保存了可用命令与踩坑经验：

| 资源 | 用途 |
|---|---|
| [SKILL.md](../examples/deepdive-photoshop-image-edit/SKILL.md) | 触发条件、端到端流程、选区策略、安全规则 |
| `scripts/prepare_workspace.py` | 盘点、逐字节备份、生成 ASCII 命名工作副本 |
| `scripts/build_repeat_mask.py` | 平均高通字形掩膜与矩形分解 |
| `scripts/content_aware_runner.jsx` | Photoshop 原生批量填充与 JPEG/PNG 导出 |
| `scripts/verify_batch.py` | 文件校验、残差模板扫描、目视 QC 拼版图 |
| `scripts/deliver_batch.py` | 预检、哈希核验写回、回滚备份 |
| [references/desktop-and-jsx-cookbook.md](../examples/deepdive-photoshop-image-edit/references/desktop-and-jsx-cookbook.md) | CUA 对话框处理、ActionManager 片段、ExtendScript 常见坑 |

这种分工是刻意设计的：**DeepDive** 跨越桌面边界，让操作者保持知情与可控；**Photoshop** 负责像素；**确定性脚本**负责备份、几何、校验与哈希。把它沉淀为 skill，下一次会话就能从经过验证的 Photoshop 流程开始，不必重新摸索对话框时机、选区几何和导出设置。
