import type { DesignSpec, Gate2HandoffItem } from '@pdf2eda/spec-schema';
import type { ModularPlacementPlan, TwoStagePcbDrcReport } from './pcb-route.js';

/**
 * Synthesizes the Gate 2 Human Polish Handoff Checklist by combining:
 * 1) Explicit `pcbConstraints.specialRouting` hints
 * 2) Automatic circuit-topology heuristics (USB diff pairs, crystal guard ring,
 *    Kelvin current-sense pairs, RF keepout, power multi-via stitching, teardrops & silkscreen)
 */
export function buildGate2HandoffChecklist(spec: DesignSpec): Gate2HandoffItem[] {
  const items: Gate2HandoffItem[] = [];
  const seenKeys = new Set<string>();

  const addItem = (item: Omit<Gate2HandoffItem, 'id' | 'done'>) => {
    const key = `${item.category}::${item.targets.slice().sort().join(',')}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    items.push({
      id: `G2-${String(items.length + 1).padStart(2, '0')}`,
      ...item,
      done: false,
    });
  };

  // 1. Explicit specialRouting hints from DesignSpec
  for (const hint of spec.pcbConstraints?.specialRouting ?? []) {
    addItem({
      priority: hint.priority,
      category: hint.kind,
      targets: hint.targets,
      instruction: hint.instruction,
    });
  }

  // 2. Automatic topology-driven heuristics
  const netNames = new Set(spec.nets.map((n) => n.name.toUpperCase()));

  // Kelvin current-sense heuristic (IN+ / IN- or INA199 / shunt resistor)
  const hasKelvinNets = netNames.has('IN+') && netNames.has('IN-');
  const senseIcs = spec.components
    .filter((c) => /INA199|INA219|INA240|电流感应|电流检测/i.test(`${c.value} ${c.type}`))
    .map((c) => c.designator);
  if (hasKelvinNets || senseIcs.length > 0) {
    addItem({
      priority: 'P0',
      category: 'kelvin',
      targets: senseIcs.length > 0 ? senseIcs : ['IN+', 'IN-'],
      instruction:
        '对电流采样电阻与检测芯片的 IN+/IN- 改为开尔文（Kelvin）差分走线：从采样电阻焊盘内侧单独引出紧耦合细线，避开大电流主路径。',
    });
  }

  // Crystal guard ring heuristic
  const xtals = spec.components
    .filter((c) => /晶振|xtal|crystal|mhz|3225/i.test(`${c.type} ${c.value} ${c.footprint}`))
    .map((c) => c.designator);
  if (xtals.length > 0) {
    addItem({
      priority: 'P0',
      category: 'crystal_guard',
      targets: xtals,
      instruction:
        '核对晶振贴近 MCU 且不在板边；OSC_IN/OSC_OUT 尽量短直、禁止底层走线，顶层做完整包地净空并打一圈 GND 过孔。',
    });
  }

  // USB differential pair heuristic
  if (
    (netNames.has('USB_D+') && netNames.has('USB_D-')) ||
    (netNames.has('DP') && netNames.has('DN'))
  ) {
    addItem({
      priority: 'P1',
      category: 'diff_pair',
      targets: ['USB_D+', 'USB_D-'],
      instruction: '复核 USB 差分对（D+/D-）紧耦合平行等长走线，尽量减少换层过孔。',
    });
  }

  // RF / Wireless keepout heuristic
  const rfParts = spec.components
    .filter((c) => /zigbee|cc2530|esp32|ble|wifi|antenna|天线|rf/i.test(`${c.type} ${c.value} ${c.footprint}`))
    .map((c) => c.designator);
  if (rfParts.length > 0) {
    addItem({
      priority: 'P0',
      category: 'rf_keepout',
      targets: rfParts,
      instruction: '确认射频模块天线区域净空（顶底层禁铺铜、禁走线、靠近板边伸出）。',
    });
  }

  // Power multi-via & standard polish items
  const powerNets = spec.nets.filter((n) => n.isPower || n.isGround).map((n) => n.name);
  if (powerNets.length > 0) {
    addItem({
      priority: 'P1',
      category: 'multi_via_power',
      targets: powerNets.slice(0, 6),
      instruction: '检查电源网络换层处使用 2~6 个并联过孔提高载流；GND 网络补齐缝合地过孔，严禁过孔打在焊盘上。',
    });
  }

  addItem({
    priority: 'P2',
    category: 'teardrop',
    targets: ['ALL_PADS'],
    instruction: '全板添加圆弧或线条形状泪滴，提高焊盘与过孔连接可靠性。',
  });

  addItem({
    priority: 'P2',
    category: 'silkscreen_style',
    targets: ['TOP_SILK'],
    instruction: '统一顶层丝印字体、高度（≥1.2mm）与朝向（不超过 2 个方向），核对无丝印压焊盘，接口与按键功能标注清晰。',
  });

  // Sort P0 -> P1 -> P2
  const order = { P0: 0, P1: 1, P2: 2 } as const;
  return items.sort((a, b) => order[a.priority] - order[b.priority]);
}

export function renderGate2HandoffMarkdown(
  spec: DesignSpec,
  checklist: Gate2HandoffItem[],
  placementPlan?: ModularPlacementPlan,
  drcReport?: TwoStagePcbDrcReport,
): string {
  const lines: string[] = [];
  lines.push(`# Gate 2 人工精修交接单：${spec.meta.projectName}`);
  lines.push('');
  lines.push('> 以下清单仅包含 Agent 自动布线难以 100% 保证的高阶工艺与视觉细节，预计工程师在嘉立创 EDA GUI 中精修 **15–20 分钟**即可交付打板。');
  lines.push('');

  if (placementPlan) {
    const o = placementPlan.setup.outline;
    lines.push('## 一、PCB 基线摘要');
    lines.push('');
    lines.push(`- **板框规格**：\`${o.widthMm} mm × ${o.heightMm} mm\`（圆角 R${o.cornerRadiusMm} mm，原点 \`${o.origin}\`，锁定：${o.locked ? '是' : '否'}）`);
    lines.push(
      `- **设计规则**：线距 \`${placementPlan.setup.rules.clearanceMil} mil\` / 信号最小线宽 \`${placementPlan.setup.rules.minTrackWidthMil} mil\` / \`${placementPlan.setup.rules.powerRuleName}\` 默认 \`${placementPlan.setup.rules.powerDefaultWidthMil} mil\` / 过孔 \`${placementPlan.setup.rules.minViaOuterMil}/${placementPlan.setup.rules.minViaInnerMil} mil\``,
    );
    lines.push(
      `- **预布局结果**：已摆放 \`${placementPlan.placements.length}\` 颗（锁定 \`${placementPlan.setup.lockedPlacements.length}\` 颗），未摆放 \`${placementPlan.unplaced.length}\` 颗，碰撞数 \`${placementPlan.collisionCount}\``,
    );
    if (drcReport) {
      lines.push(
        `- **两阶段 DRC**：${drcReport.ok ? '✅ PASSED（0 违例，0 飞线）' : `⚠️ 存在未通过项（布局违例=${drcReport.stage1Layout.violations}，最终违例=${drcReport.stage2Final.violations}，飞线=${drcReport.stage2Final.ratlineCount}）`}`,
      );
    }
    lines.push('');
  }

  lines.push(`## 二、人工精修检查项（共 ${checklist.length} 项，按优先级排序）`);
  lines.push('');
  for (const item of checklist) {
    const box = item.done ? '[x]' : '[ ]';
    lines.push(
      `- ${box} **[${item.priority}] \`${item.id}\` (${item.category})** · 目标：\`${item.targets.join(', ')}\` — ${item.instruction}`,
    );
  }
  lines.push('');

  return lines.join('\n');
}
