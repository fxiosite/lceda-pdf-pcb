# lceda-pdf-pcb (`pdf2eda`)

面向电子工程师的**人机协同 PDF 原理图逆向建档与 PCB 基线生成工具**（基于嘉立创 EDA 专业版 `lceda-pro` CLI）。

> **核心理念**：不追求脆弱的“黑盒一步到位 100% 替代人工”，而是让 **程序 + Agent 扛掉 85% 的机械重复劳动**（PDF/BOM 提取、料号校验、引脚探针、原理图重建、100% 网表比对、PCB 规则与 0-DRC 基线），把剩下 **15% 需要工程判断与高阶工艺的部分**显式沉淀为**两个标准化人工闸门**，把传统人工 1 个下午（~4 小时）的工作量压缩到 **20–30 分钟**。

---

## 核心流程（5 阶段 + 双人工闸门）

```mermaid
flowchart LR
    S0["输入<br/>原理图 PDF + 可选 BOM/规范"] --> S1["Stage 1: 双通道提取<br/>矢量解析 + 视觉复核"]
    S1 --> S2["Stage 2: 标准化中间档案<br/>design-spec.json"]
    S2 --> G1{{"👤 人工闸门 ①<br/>确认红/黄预警项"}}
    G1 --> S3["Stage 3: 原理图重建<br/>7 规则库门禁 + Probe/Wire-First<br/>0-ERC & 100% 网表真值校验"]
    S3 --> S4["Stage 4: PCB 基线生成<br/>规则/板框/锁定位/预布局/0-DRC"]
    S4 --> G2{{"👤 人工闸门 ②<br/>按《精修交接单》精修 15 分钟"}}
```

---

## 仓库结构

```text
lceda-pdf-pcb/
├── docs/
│   ├── proposal.md        # 立项方案：痛点、产品定位、人机分工边界与成功指标
│   ├── architecture.md    # 通用架构设计：5 阶段流水线、双通道提取与双闸门机制
│   ├── spec-schema.md     # 核心中间格式 design-spec.json 规范与约束规则
│   └── dev-plan.md        # 分阶段原子开发计划（以 1-USB简易电流表 为样板 + 6 板验证）
├── packages/
│   ├── spec-schema/       # design-spec Zod Schema、引脚守恒校验与 Diff 引擎
│   ├── pdf-ingest/        # 矢量 PDF + BOM 解析、视觉切块与 Gate 1 异常清单生成
│   ├── eda-builder/       # lceda-pro CLI 驱动：库校验、探针、原理图/PCB 构建与 Gate 2 交接单
│   └── cli/               # 统一命令行入口（pdf2eda）
├── examples/              # 脱敏最小样例（不含本地 ref-doc 原始考题）
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
└── vitest.config.ts
```

> **说明**：本地验证集 `ref-doc/`（含 7 套从简到难的参考板子）已加入 `.gitignore`，仅用于本地开发与回归验证，不纳入版本库。

---

## 文档导航

1. [立项方案与人机协同边界（proposal.md）](docs/proposal.md)
2. [通用系统架构设计（architecture.md）](docs/architecture.md)
3. [中间电子档案规范（spec-schema.md）](docs/spec-schema.md)
4. [分阶段开发与 7 板验证计划（dev-plan.md）](docs/dev-plan.md)
5. [实战复盘与避坑经验总结（lessons-learned.md）](docs/lessons-learned.md)
