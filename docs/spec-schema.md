# 中间电子档案规范：`design-spec.json`（Schema v1）

`design-spec.json` 是 `lceda-pdf-pcb` 的核心中间表示（IR）。它既作为 **PDF/BOM 提取结果的结构化归档**，也是 **人工闸门 ① 审核的载体**，同时作为 **EDA 自动重建与 100% 网表验收的唯一真值**。

---

## 1. 顶层结构概览

```json
{
  "schemaVersion": "1.0.0",
  "meta": {
    "projectName": "USB-Ammeter",
    "schematicName": "SCH-USB简易电流表",
    "pcbName": "PCB-USB简易电流表",
    "sourcePdf": "ref-doc/1-USB简易电流表/原理图.pdf",
    "sourceBom": "ref-doc/1-USB简易电流表/物料清单.xlsx",
    "pageCount": 1,
    "unit": "10mil"
  },
  "bom": [],
  "components": [],
  "symbolOverrides": [],
  "blocks": [],
  "nets": [],
  "netPorts": [],
  "ncPins": [],
  "pcbConstraints": {},
  "humanReview": {
    "gate1OpenQuestions": [],
    "gate2HandoffChecklist": []
  }
}
```

---

## 2. 关键字段规则（从 `1-USB简易电流表` 实战提炼）

### 2.1 `bom[]` 与 `components[]`
- `bom` 保留原始物料行（含 `lcsc` 立创 C 编号、封装、标称值、精度如 `±0.1%`、数量与位号数组）。
- `components` 为按位号展开后的逐器件记录：
  - `designator`：唯一位号（如 `U2`、`R6`、`SW1`）
  - `lcsc`：立创商品编号（缺失时为 `null`，自动触发 Gate 1 `MISSING_LCSC` 预警）
  - `blockId`：所属原理图功能区 ID（用于按原 PDF 分区排版）
  - `displayProps`：控制原理图上显示哪些属性（如普通电阻显示位号+值，`R4/R5/R7/R8` 额外显示 `±0.1%`，`F1` 仅显示位号）
  - `probeStatus`：`"pending" | "resolved"`（`Probe-First` 阶段回填真实引脚几何）

### 2.2 `symbolOverrides[]`（非标符号修改声明）
针对原 PDF 符号样式与立创默认库不一致的情况（例如 `1-USB简易电流表` 中的 `TS24CA` 轻触开关或 `USB1` 外壳脚编号）：
```json
{
  "lcsc": "C393942",
  "designators": ["SW1", "SW2", "SW3"],
  "reason": "按原 PDF 调整 1/2（下）与 3/4（上）开关符号样式",
  "patchMode": "esym_file",
  "esymPath": "overrides/ts24ca-modified.esym"
}
```

### 2.3 `nets[]` 与 `netPorts[]`（兼容无名网络与跨块端口）
- **核心规则**：网表比对**永远以引脚集合（Pin Set）为真值，而非仅靠网络名**。
- 支持 **无名网络**（`unnamed: true`，如 `R4/R5` 分压中点 → `U3.+IN`），避免因为 EDA 自动生成 `$1N123` 导致误报。
- 引脚引用支持两阶段表示：
  - 探针前允许功能 token（如 `"X1.OSC_IN"`），并标记 `pinRefType: "symbolic"`；
  - 探针后强制解析为物理引脚号（如 `"X1.1"`），并生成最终用于 Diff 的规范化真值表。
- `netPorts[]` 记录跨块/跨页端口别名对（如 `PA1 ↔ ADC_CURRENT`、`PB6 ↔ I2C1_SCL`），网表校验器会自动合并等价网络。

### 2.4 `ncPins[]`（显式非连接引脚）
- 显式列出所有原 PDF 打 `X` 的引脚（如 `U2` STM32 的 29 个未用 IO、`U1.4`、`USB1.3/9`）。
- 任何未出现在 `nets` 也未出现在 `ncPins` 的物理引脚，静态校验器将直接报 **引脚不守恒（`PIN_UNACCOUNTED`）**，阻断进入下一阶段。

### 2.5 `pcbConstraints`（参数化 PCB 约束）
将自然语言规范转成机器可执行的 JSON：
- `layers`：层数（如 `2`）
- `boardOutline`：`{ widthMm, heightMm, cornerRadiusMm, origin: "bottom-left", locked: true }`
- `rules`：安全间距、信号最小线宽、电源网络类（`POWER` 默认 20mil / 最小 10mil + 适用网络列表）、差分对规则、过孔外径/内径最小值
- `lockedPlacements[]`：固定坐标、旋转角与锁定标志（如 `USB1: (5, 10) 270°`）
- `placementHints[]`：相对约束（`edge` 靠板边、`near: "U2"` 靠近主控、`decouplingFor: "U2"` 退耦电容先大后小）
- `specialRouting[]`：高阶工艺标记（`kelvin`、`crystal_guard`、`diff_pair`、`rf_keepout`、`multi_via_power`），自动转化为布线约束或 Gate 2 交接项。

### 2.6 `humanReview`（双人工闸门数据结构）
- `gate1OpenQuestions[]`：每条包含 `id`、`severity`（`"blocker" | "warning"`）、`category`、`target`、`message`、`candidates[]`、`resolution`（人工确认结果）。
- `gate2HandoffChecklist[]`：每条包含 `priority`（`"P0" | "P1" | "P2"`）、`category`、`targets[]`、`instruction`、`done: boolean`。

---

## 3. 静态校验铁律（`pdf2eda check-spec`）

进入 `Stage 3` 前必须全部通过以下 5 项校验：
1. **Schema 合法性**：Zod 严格校验通过，无非法枚举或缺失必填字段。
2. **BOM ↔ Components 守恒**：数量与位号 1:1 匹配。
3. **无未解 Blocker**：`gate1OpenQuestions` 中 `severity === "blocker"` 的条目全部具备有效 `resolution`。
4. **单脚网络检测**：非 `ncPins` 且仅连接 1 个引脚的网络必须显式标注原因或报错。
5. **跨页/跨块网络命名一致性**：编辑距离为 1 的相似网络名（排除差分对 `_P/_N`、`+/-` 与编号序列）自动告警。

### PCB 焊盘附近放置

对 `pcbConstraints.placementHints` 中的 `near` 和 `decoupling`，可选填 `targetOffsetMm`。其 x、y 为目标器件未旋转时，目标焊盘相对封装锚点的毫米偏移。规划器按目标器件的角度旋转偏移，再搜索可放置位置。未填写时仍按器件锚点搜索。下面的偏移只适用于本次实测的顶层 LQFP-48 封装。

```json
{"rule":"decoupling","designators":["C3"],"target":"U2","targetOffsetMm":{"x":1.25,"y":-4.25}}
```

这是布局建议。实际焊盘距离、回流通路、屏蔽与过孔仍需按生成的 PCB 复核。
