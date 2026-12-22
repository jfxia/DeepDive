---
name: deepdive-photoshop-image-edit
description: >
  Use DeepDive to launch and operate Adobe Photoshop on Windows for image editing and restoration, especially removing visible watermarks or credit marks such as "AI生成", "豆包AI生成", "WORKBUDDY" from image corners, on one image or a whole folder, with Photoshop built-in scripts and Content-Aware Fill. Triggers include PS修图, Photoshop去水印, 去掉图片右下角的字, 批量清理图片角标, 用DeepDive启动Photoshop, 用Photoshop脚本批量处理图片. Also applies to other localized Photoshop edits that can be driven by JSX. Not for creating new artwork from scratch.
---

# DeepDive + Photoshop 图片编辑

把 DeepDive 当作“启动 Photoshop、喂给它原生脚本、观察进度”的桌面通道；真正的像素修改交给 Photoshop 内置功能（首选 Content-Aware Fill / 内容识别填充）。Python 只做盘点、逐字节备份、水印掩膜、生成 JSX、质量检查和最终写回。

**默认不要**改走 OpenCV/Pillow 外部修补、半透明反解等绕路：在纹理和线条背景上容易出现鬼影轮廓，而且违背“用 Photoshop 修”的要求。只有用户明确要求外部算法时才这样做。

## 硬约束

- 先读 `computer-use` skill，再调用任何 `cua` 工具。遵守前台、安全确认和文件权限规则。
- 如果当前会话没有 DeepDive 工具，不要声称已用插件；告知用户需要启用 DeepDive。若 `deepdive_run` 启动后仅末尾观察报 stale，以 `cua.listApps()` 确认 Photoshop 已启动即可。
- 修改前把原图逐字节备份到工作区。不要直接在唯一原件上试验。先生成试验输出、检查，再写回。
- 命令行只放 ASCII 参数。工作目录用 ASCII（例如 `D:/repo/.work_batch`）；带中文的源路径通过 UTF-8 JSON 配置传给脚本。
- 写回 workspace 外是提权操作：只在成品校验后，对精确写回命令申请一次 `danger-full-access`。
- 不要把“填充完成”当成“质量合格”。逐张看结果；批量后至少检查全部输出的小图与可疑图的大图。

## 工作流

### 1. 盘点与隔离

用 bundled Python（`load_workspace_dependencies` 返回的 `python.exe`）运行 skill 的脚本。示例：

```powershell
& $py -X utf8 '<SKILL_DIR>/scripts/prepare_workspace.py' --config 'D:\repo\job_config.json'
```

`job_config.json`：

```json
{"source": "D:\\path\\图片", "work": "D:\\repo\\.work_batch"}
```

可选 `"names": ["a.jpg", "b.png"]` 做小批试验。脚本会产生 `manifest.json`、`originals/`（原名逐字节备份）、`input_ascii/000.jpg...`（供 Photoshop 打开）、`logs/`、`review/`。检查格式、尺寸、模式、数量，并用 `read_image` 看若干整图和右下角；一般水印贴右下角。

### 2. 用 DeepDive 启动 Photoshop

`cua.findApps("Photoshop")` 取真实 selector，调用 `deepdive_run` 以该 selector 启动并等待窗口。随后用 `cua_run_code` 截图确认已到首页或工作区。详细代码、对话框和退出方式见 `references/desktop-and-jsx-cookbook.md`。

### 3. 定位水印，选择选区策略

- **单图 / 偶尔一次 / 背景平滑**：从图像和数值确定文字整体包围盒，四边留 2–3 px，用矩形选区。水印通常比目测亮边稍宽，留边可覆盖抗锯齿和 JPEG 渗色。
- **同款水印、对齐的一批图**：用字形贴合掩膜，只填被水印覆盖的笔画。对 100 张 1000×1370 的实测，整块矩形容易把屋檐、桌腿、衣纹、浪花等原有线稿抹掉或错造；字形掩膜能保留字间结构。

对重复水印：

```powershell
& $py -X utf8 '<SKILL_DIR>/scripts/build_repeat_mask.py' --work 'D:\repo\.work_batch' --roi 820 1260 1000 1370 --bounds 878 1308 996 1365 --dilate 2
```

原理：对每张原图算 `灰度 - GaussianBlur(7)`，跨图平均会消掉不同背景、留下共同亮色叠加层。`avg_highpass.npy` 保存模板；`raw core` 经 `MaxFilter(3)` 膨胀 `--dilate` 次生成掩膜，再拆成少量矩形的并集，写入 `rects.json`。**不要先做开运算**，会吃掉小字和细笔画，导致输出仍有白点。先看 `review/watermark_mask_preview.png`，再用它和原图叠边核对；阈值不合适就调 `--core-threshold/--strong-threshold/--dilate`。对仅少量复杂样本，可先用 `--names` 只处理这些样本。

单图自定义选区时可不建掩膜，直接在下一步用 `--box x1,y1,x2,y2`（右下坐标按排他边界处理，必要时加重复 `--box`）。

### 4. 生成并运行 Photoshop 原生脚本

```powershell
& $py -X utf8 '<SKILL_DIR>/scripts/plan_content_aware.py' --work 'D:\repo\.work_batch' --rects rects.json --output-subdir trials_ps --quality 12
```

生成 `photoshop_run.jsx`（ASCII-only，已内嵌 PNG/JPEG 输出逻辑、日志、异常处理）。先可用 `--ids 0,10,19,76` 跑一批。通过 `cua_run_code` 对 Photoshop 窗口发 `Ctrl+O`，在“打开”对话框文件名框填该 JSX 的绝对路径，回车。若出现运行脚本的确认框，且用户已授权使用 Photoshop 脚本，则 `invoke` `是(Y)`；否则不要越过确认。等待期间看窗口标题或 `trials_ps` 文件数；不要重复发送输入。

脚本逐张：打开 ASCII 副本 → 逐矩形 `selection.select`（首矩形 REPLACE，其余 EXTEND）→ Content-Aware Fill 100% → 保存到试验目录 → 关闭且不保存对输入的修改。原图此时完全没动。

### 5. 质量检查与迭代

```powershell
& $py -X utf8 '<SKILL_DIR>/scripts/verify_batch.py' --work 'D:\repo\.work_batch' --output-subdir trials_ps
```

它验证每个输出能打开、格式/尺寸正确；若有平均模板，会算水印残差相关比例（实测清理后的正值应接近 0，通常小于约 0.05；大于阈值会标记），生成 `review/qc_output_pages_*.jpg`（每页 20 张右下角放大）。**必须看这些接触表并放大可疑图**。残差扫描只能抓“共同文字形状还在”，抓不到被填充成别的纹理。

常见问题：

- 输出仍有共同的小白点/文字边：掩膜漏边，增大 `--dilate` 或改用未 eroded 的 raw core；重新生成 `rects.json` 和 JSX 后重跑。
- 背景线稿被抹平/生成怪纹：改用字形掩膜而非整矩形；若仍明显，单独对该张换更贴的阈值或缩小掩膜，不要宣称完美。
- 颜色偏/替换图：检查 `--output-subdir`、格式与文件编号映射。

### 6. 写回并最终核对

```powershell
& $py -X utf8 '<SKILL_DIR>/scripts/deliver_batch.py' --work 'D:\repo\.work_batch' --output-subdir trials_ps
```

脚本先逐张确认原图自盘点后未变化、备份哈希一致、输出有效，再复制到原目录并重算 SHA-256，写 `delivery_report.json`。若源目录是中文路径、脚本自身参数仍全 ASCII。首次写 workspace 外若被沙箱拒绝，对**同一条**命令申请 `danger-full-access` 一次。

最后再直接对目标目录做一次独立确认：数量等于清单、文件非空、Pillow 可验证、随机打开成品图检查；不要把试验目录当成已交付。保留 `originals/` 备份；清理其余临时目录与脚本，关闭自己启动的 Photoshop。最终向用户简报数量、位置、验证结果与备份位置，并如实说明复杂背景上内容识别重建的局限。

## 工具索引

- `scripts/prepare_workspace.py`：盘点、原名备份、ASCII 副本、manifest。
- `scripts/build_repeat_mask.py`：跨图平均高通、字形掩膜、矩形分解。
- `scripts/plan_content_aware.py`：生成嵌入 `content_aware_runner.jsx` 的可运行 JSX。
- `scripts/verify_batch.py`：格式检查、残差模板扫描、QC 接触表。
- `scripts/deliver_batch.py`：预检、写回、哈希确认、回滚备份说明。
- `references/desktop-and-jsx-cookbook.md`：DeepDive/CUA 启动与对话框代码、ActionManager 片段、已踩过的坑。

本 skill 的脚本来自实际 100 张古风插画的批处理；换项目时仍需重新定位水印（位置、颜色、透明度、尺寸可不同），不要硬编码上一项目的坐标。
