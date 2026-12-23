# lceda-pdf-pcb 分阶段开发与多板验证计划

> 本文档制定本项目的**研发规则、阶段划分与原子级验收任务**。策略为：**先以 `1-USB简易电流表` 跑通并打磨通用骨架（Phase M1–M4），再以 `ref-doc/` 中其余 6 套板子做阶梯式泛化验证（Phase M5）**。

---

## 一、工程与协作规则（先立规则）

### 1.1 代码与仓库规则
1. **零硬编码特定板子逻辑**：`packages/` 内任何代码不得硬编码 `USB简易电流表` 的器件位号、坐标或网络名；所有板级差异必须完全由 `design-spec.json` 驱动。
2. **禁止提交私有/考题原始资料**：`ref-doc/`、`work/`、`out/`、`*.eprj3` 全部留在 `.gitignore` 中，仓库内仅保留通用代码、文档与脱敏最小单元测试夹具（`examples/`）。
3. **真实门禁优先**：单元测试可用最小 JSON/网表夹具；集成验收必须对接真实 `lceda-pro` CLI 并通过 ERC + 网表 Diff + `format validate` / 严格 DRC。
4. **原子提交与自检**：每个任务完成后单独提交，格式 `<type>(<scope>): [<TaskID>] <summary>`，提交前必须通过 `pnpm typecheck && pnpm test`。

### 1.2 任务验收清单（每个 Task 必过）
- [ ] **范围清晰**：仅修改任务声明的模块，无临时垃圾文件混入。
- [ ] **强类型校验**：外部 JSON/BOM/CLI 返回全部使用 Zod 校验，无随意 `any`。
- [ ] **人机闸门可追溯**：所有无法自动确定的项均写入 `gate1OpenQuestions` 或 `gate2HandoffChecklist`，不静默吞错。
- [ ] **单测覆盖**：核心算法包含正常路径 + 至少 2 个异常/边界用例。

---

## 二、Phase M1：工程基座与 `spec-schema` 真值底座（4 个任务）

### `M1-01` Monorepo 工具链完善与 `pnpm install` 跑通
- **目标**：补齐根配置与 4 个子包的 `package.json`/`tsconfig.json`，安装核心依赖（`zod`、`xlsx`、`vitest`、`tsx`、`typescript`）。
- **验收**：`pnpm install && pnpm typecheck && pnpm test` 退出码 0。

### `M1-02` `design-spec.json` Zod Schema 实现
- **涉及文件**：`packages/spec-schema/src/schema.ts`、`packages/spec-schema/test/schema.test.ts`
- **目标**：严格落地 `docs/spec-schema.md` 定义的全部字段（含 `bom`、`components`、`symbolOverrides`、`blocks`、`nets`、`netPorts`、`ncPins`、`pcbConstraints`、`humanReview`）。
- **验收**：能无损校验基于 `1-USB简易电流表` 脱敏结构构造的完整样例，以及拦截非法字段。

### `M1-03` 静态守恒校验器（Gate 1 规则引擎）
- **涉及文件**：`packages/spec-schema/src/validator.ts`、`packages/spec-schema/test/validator.test.ts`
- **目标**：实现 5 大静态校验（BOM↔器件守恒、引脚守恒、未解 Blocker 检查、单脚悬空网络告警、相似网络名拼写告警），自动生成结构化 `gate1OpenQuestions`。
- **验收**：单测覆盖缺失 C 编号、漏连引脚、拼写误差（`USB_D-` vs `USB_DM`）、无名网络合法放行。

### `M1-04` 引脚集合网表 Diff 引擎
- **涉及文件**：`packages/spec-schema/src/netlist-diff.ts`、`packages/spec-schema/test/netlist-diff.test.ts`
- **目标**：实现与网络名解耦的**引脚集合归一化比对引擎**，支持 NetPort 别名合并、无名网络按引脚集合自动对齐、输出精准缺失/多余引脚报告。
- **验收**：在包含 2 条无名网络 + 8 对端口别名的测试夹具上达到 100% 精确匹配，注入 1 根错线/漏线时能准确定位位号与引脚。

---

## 三、Phase M2：`pdf-ingest` 双通道提取与 Gate 1（3 个任务）

### `M2-01` 通用 BOM 解析器（Excel / CSV）
- **涉及文件**：`packages/pdf-ingest/src/bom-parser.ts`
- **目标**：自动识别常见中文/英文表头（位号/Designator、值/Value、封装/Footprint、商品编号/LCSC），展开位号列表（`R1,R2`、`C3-C9`），输出标准 `bom[]` 与 `components[]`。
- **验收**：在 `ref-doc/1-USB简易电流表/物料清单.xlsx` 上精确解析出 20 行 BOM、37 颗器件、20 个 C 编号。

### `M2-02` 矢量 PDF 文本坐标与分区切图工具
- **涉及文件**：`packages/pdf-ingest/src/pdf-extractor.ts`
- **目标**：封装 `pdftotext -bbox`（词块与坐标提取）+ `pdftoppm`（高分整页图 + 按模块边界自动/配置切图），输出供程序校验与多模态 Agent 核对的统一工件目录。
- **验收**：对 `1-USB简易电流表/原理图.pdf` 输出带坐标词表（400+ 词块）与高清分块图。

### `M2-03` Gate 1 异常清单渲染与人工确认合并器
- **涉及文件**：`packages/pdf-ingest/src/gate1.ts`、`packages/cli/src/commands/ingest.ts`
- **目标**：生成人类可读的 `gate1-review.md`，并支持 `pdf2eda approve --answers <file>` 将人工确认结果合并回写为 `design-spec.locked.json`。
- **验收**：存在 Blocker 时 `build-sch` 拒绝执行；人工确认后自动解锁。

---

## 四、Phase M3：`eda-builder` 原理图重建与三重门禁（4 个任务）

### `M3-01` `lceda-pro` 会话守卫与 7 规则库校验门禁
- **涉及文件**：`packages/eda-builder/src/session.ts`、`packages/eda-builder/src/lib-gate.ts`
- **目标**：封装 `guiConflict` 检测、无头会话生命周期（异常退出自动 `--destroy`）、调用 `LIB_Device` 完成全部 C 编号回读与 7 规则防幻觉门禁。
- **验收**：在 `1-USB简易电流表` 20 个 C 编号上 100% 实测通过；伪造错误 C 编号时自动拦截。

### `M3-02` 自定义符号补丁与 Probe-First 引脚探测
- **涉及文件**：`packages/eda-builder/src/symbol-override.ts`、`packages/eda-builder/src/probe.ts`
- **目标**：支持按 `symbolOverrides` 注入修改后的工程库符号（如 `TS24CA`）；批量放置器件后回读 `SCH_SourcePin.getGeometry`，将功能 token 解析为物理引脚号并记录半格偏移。
- **验收**：37 颗器件引脚几何 100% 回读成功，无未解析引脚 token。

### `M3-03` Wire-First 分区原理图生成器
- **涉及文件**：`packages/eda-builder/src/sch-builder.ts`
- **目标**：基于 `blocks` + `pin-geometry.json` 自动生成正交导线、共享电源/地符号、网络标签、NetPort、NC 标记及 0 压线属性文字，执行 `waitForPersistReady` + `waitForAllDocsConsistent` 屏障。
- **验收**：在 `1-USB简易电流表` 上一键生成可打开的 9 分区原理图。

### `M3-04` 原理图三重门禁与视觉复核导出
- **涉及文件**：`packages/eda-builder/src/sch-verify.ts`
- **目标**：自动串联 `SCH_SourceDrc`（0 Fatal / 0 Error）+ `netlist-diff`（100% 匹配）+ `format validate`（`value.ok === true`），并导出原理图 PNG 供人工目视对照。
- **验收**：`1-USB简易电流表` 三重门禁 100% 通过。

---

## 五、Phase M4：`eda-builder` PCB 基线与 Gate 2 交接单（3 个任务）

### `M4-01` PCB 规则、板框与固定接口锁定器
- **涉及文件**：`packages/eda-builder/src/pcb-setup.ts`
- **目标**：校验 Board↔Schematic 绑定并同步网表；按 `pcbConstraints` 写入设计规则、圆角板框与左下原点、锁定 `lockedPlacements`。
- **验收**：`1-USB简易电流表` 自动生成 `60×20mm R2` 锁定板框、`POWER` 规则、以及精准锁定的 `USB1`/`USB2`/`H1`。

### `M4-02` 模块化预布局、自动布线、铺铜与严格 DRC 闭环
- **涉及文件**：`packages/eda-builder/src/pcb-route.ts`
- **目标**：依据 `placementHints` 做无碰撞预布局（退耦电容就近、晶振近 MCU、按键/排针靠板边），执行布局 DRC → 电源主干预布 → 全网自动布线 → 双面 GND 铺铜 → 丝印标注 → 严格 `PCB_Drc` 0 违例验收。
- **验收**：`1-USB简易电流表` 实现 100% 布通（`ratlineCount = 0`）与严格 DRC 0 违例。

### `M4-03` Gate 2《人工精修交接单》生成与 GUI 置顶交付
- **涉及文件**：`packages/eda-builder/src/handoff.ts`
- **目标**：将 `specialRouting`（开尔文采样、晶振包地、多过孔载流、泪滴与丝印字体等）自动渲染为精确到位号/网络的 `handoff-checklist.md`，导出 Gerber/BOM/PDF，并在嘉立创 EDA GUI 中置顶打开工程。
- **验收**：端到端 `pdf2eda` 在 `1-USB简易电流表` 上跑通并输出完整电子档案与精修清单。

---

## 六、Phase M5：6 板阶梯验证与通用骨架加固（验证矩阵）

完成 `1-USB简易电流表` 样板后，使用 `ref-doc/` 下其余 6 套板子逐一验证并反哺通用骨架（每块板记录真实通过率、人工介入耗时与新暴露的边界问题）：

| 顺序 | 验证板（`ref-doc/`） | 重点验证的通用能力 | 通过标准 |
| :---: | :--- | :--- | :--- |
| **V1** | `4-电压电阻检测板` | 模拟多路采样、精密电阻属性显示、开尔文/分压网络提取 | 原理图三重门禁 100% + PCB 0-DRC 基线 |
| **V2** | `6-0-20mA电流输出板` | 工业模拟输出、多电源域区分、模拟地/数字地交接提示 | 原理图三重门禁 100% + PCB 0-DRC 基线 |
| **V3** | `2-USB集线器检测板` | USB 差分对（D+/D-）自动识别与差分规则/等长提示 | 差分对自动建规则 + 三重门禁 + 0-DRC |
| **V4** | `7-空气质量监测板` | 多传感器模块接口、异构封装探针与板边布局提示 | 原理图三重门禁 100% + PCB 0-DRC 基线 |
| **V5** | `3-Zigbee学习板` | 射频模块与天线净空区（`rf_keepout`）自动识别与交接 | 射频禁布/净空清单完整 + 0-DRC 基线 |
| **V6** | `5-STM32F405RGT6开发板` | 高引脚 MCU + 多页原理图跨页网络合并与跨页端口校验 | 多页合并网表 100% 一致 + 0-ERC + PCB 基线 |
