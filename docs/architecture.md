# lceda-pdf-pcb 通用系统架构设计

## 1. 总体分层架构

系统划分为 4 个职责单一的 TypeScript 子包（`pnpm workspace`），通过文件系统上的 JSON/YAML 产物解耦，天然支持**断点续跑、人工介入编辑、Git 审计与多模型协作**：

```text
packages/
├── spec-schema/   # 第 1 层：协议与真值层（Zod Schema、引脚守恒校验、网表引脚集合 Diff）
├── pdf-ingest/    # 第 2 层：多源提取层（BOM 解析、矢量 PDF 文本/图元抽取、分区裁剪、Gate 1 生成）
├── eda-builder/   # 第 3 层：EDA 确定性构建层（lceda-pro CLI 驱动、库门禁、探针、原理图/PCB 生成、Gate 2）
└── cli/           # 第 4 层：编排入口层（pdf2eda 子命令编排与报告渲染）
```

---

## 2. 5 阶段流水线与核心数据流

### Stage 1：双通道提取（`pdf-ingest`）
- **输入**：`原理图.pdf`（必需）、`物料清单.xlsx/.csv`（可选）、`设计规范.pdf/.md`（可选）。
- **矢量通道**：
  - 调用 `pdftotext -bbox` 提取全页带精确坐标的词块（位号、网络标签、参数、标题栏）。
  - 可选 `pymupdf` 辅助提取矢量线段与交叉节点，用于校验连通性与分块边界。
- **视觉通道**：
  - 按 220–400 dpi 渲染整页 PNG，并按功能区自动/半自动裁剪高清局部图（供多模态 Agent 逐块核对引脚、NC 叉号、端口菱形、无名网络）。
- **BOM 归一化**：
  - 解析 Excel/CSV，将位号范围（如 `R1,R2` 或 `C3-C9`）展开为逐器件清单，提取值、封装与立创 C 编号。
- **输出**：`spec.draft.json` + `gate1-review.md`（异常预警清单）。

### Stage 2：中间电子档案与 👤 人工闸门 ①（`spec-schema`）
- 运行静态一致性校验（**无需启动 EDA**）：
  1. **器件守恒**：`bom` 展开的位号集合 === `components` 位号集合。
  2. **引脚守恒**：每个器件的 `已连接引脚 + NC 引脚` 与封装预期引脚数核对，标记缺失或重复引脚。
  3. **网络合法性**：识别单引脚悬空网络（潜在漏连）、相似网络名拼写预警（如 `USB_D-` vs `USB_DM`）、端口成对检查。
  4. **料号完整性**：标记缺失 C 编号或需要特殊符号修改的器件（`symbolOverrides`）。
- **👤 人工闸门 ① 规则**：
  - 若存在 `severity: "blocker"` 的未确认项，流水线**强制暂停**，输出 `gate1-review.md`。
  - 工程师直接补充确认答案（写入 `review-answers.json` 或直接编辑 `design-spec.json`）后，执行 `pdf2eda approve` 锁定为 `design-spec.locked.json`。

### Stage 3：原理图确定性重建与三重门禁（`eda-builder`）
严格遵循 `lceda-pro` 工程铁律，分 5 个子步骤执行：
1. **环境与会话守卫**：检测 `guiConflict`，确保无头会话独占创建，结束后必须 `--destroy` 回收。
2. **7 规则器件库回读门禁**：调用 `LIB_Device.getByLcscIds` 逐一验证全部 C 编号（存在性、值、大类、引脚数、耐压/功率、极性、MPN），杜绝幻觉料号。
3. **自定义符号补丁（可选）**：若 `design-spec.json` 声明了 `symbolOverrides`（如 `TS24CA` 调整 1/2 与 3/4 脚样式，或 `USB1` 外壳重编号），先通过 `LIB_Symbol` 拉取并生成工程库符号。
4. **Probe-First 引脚几何探测**：批量放置器件后，调用 `SCH_SourcePin.getGeometry` 实测每个引脚的真实编号、名称、绝对坐标与半格偏移（±5/±15），自动将规格中的功能 token（如 `X1.OSC_IN`）解析为物理数字引脚号，回写 `pin-geometry.json`。
5. **Wire-First 分区连线 + 三重门禁**：
   - 按 `blocks` 分区正交布线（独立 X/Y 走线通道，零意外交叉）、放网络标签/端口、打 NC 标记、控制文字 0 压线；
   - 执行等待屏障：`waitForPersistReady()` → `waitForAllDocsConsistent()`；
   - **三重门禁**：
     - 门禁 A：`SCH_SourceDrc`（ERC Fatal = 0，Error = 0）；
     - 门禁 B：**网表引脚集合 100% Diff**（导出实际网表与 `design-spec.locked.json` 按引脚集合逐网比对——兼容无名网络与 NetPort 别名合并）；
     - 门禁 C：`lceda-pro format validate`（校验 `value.ok === true`）。

### Stage 4：PCB 约束落地与 0-DRC 基线（`eda-builder`）
1. **同步网表导入 PCB**：校验 Board 与 Schematic UUID 绑定，一次性导入全部封装。
2. **规则与板框参数化落地**：根据 `pcbConstraints` 自动写入安全间距、信号最小线宽、电源网络类（如 `POWER`）、差分对、过孔尺寸；绘制圆角板框并设原点、锁定板框。
3. **固定器件锁定 + 模块化预布局**：先精准摆放并锁定 `lockedPlacements`（如 USB 接口、排母），再围绕主控/电源/采样区做无碰撞预布局（退耦电容就近、晶振近 MCU、按键/排针靠板边）。
4. **两阶段 DRC 闭环**：布局前检查重叠与外廓间距 → 电源粗线预布 + 全网自动布线 + 顶底层 GND 铺铜 + 功能丝印 → `PCB_Drc.checkDetailed` 严格 0 违例。

### Stage 5：交付与 👤 人工闸门 ②（《精修交接单》）
- 自动导出生产与复核包（原理图 PNG、PCB PDF、BOM、Gerber、网表 Diff 报告）。
- 自动生成 **`handoff-checklist.md`（按 P0/P1/P2 排序）**：将 `pcbConstraints.manualPolishHints`（开尔文差分采样、晶振包地净空、电源换层多过孔、RF 天线净空、泪滴与丝印字体统一等）精准映射到具体位号与坐标。
- 将最终 `.eprj3` 在嘉立创 EDA GUI 中置顶打开，供工程师完成最后 15 分钟精修。

---

## 3. 通用 CLI 命令设计（`pdf2eda`）

```bash
# 1. 解析 PDF + 可选 BOM/规范，输出 spec.draft.json 与 Gate 1 预警清单
pdf2eda ingest --pdf <sch.pdf> [--bom <bom.xlsx>] [--rules <spec.pdf>] --out <work-dir>

# 2. 校验 spec 静态守恒规则并打印 Gate 1 待确认项
pdf2eda check-spec <work-dir>/design-spec.json

# 3. 驱动 lceda-pro 执行库门禁 + 探针 + 原理图重建 + 三重门禁验收
pdf2eda build-sch <work-dir>/design-spec.json --project <out.eprj3>

# 4. 驱动 lceda-pro 执行 PCB 规则/板框/预布局/布线/铺铜/0-DRC + 生成 Gate 2 交接单
pdf2eda build-pcb <work-dir>/design-spec.json --project <out.eprj3>

# 5. 独立回归验收（离线校验 + 网表 Diff + 导出对比报告）
pdf2eda verify <work-dir>/design-spec.json --project <out.eprj3>
```
