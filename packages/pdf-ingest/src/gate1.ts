import {
  validateDesignSpec,
  type DesignSpec,
  type Gate1Question,
  type SpecValidationReport,
} from '@pdf2eda/spec-schema';

export function renderGate1Markdown(spec: DesignSpec, report: SpecValidationReport): string {
  const lines: string[] = [];
  lines.push(`# Gate 1 人工确认清单：${spec.meta.projectName}`);
  lines.push('');
  lines.push(`- **来源 PDF**：\`${spec.meta.sourcePdf}\``);
  if (spec.meta.sourceBom) {
    lines.push(`- **来源 BOM**：\`${spec.meta.sourceBom}\``);
  }
  lines.push(
    `- **统计**：BOM ${report.stats.bomLineCount} 项 / 器件 ${report.stats.componentCount} 颗 / 网络 ${report.stats.netCount} 条 / NC ${report.stats.ncPinCount} 脚`,
  );
  lines.push(
    `- **Gate 1 状态**：${report.canProceedToBuild ? '✅ 可进入 Stage 3 原理图重建' : `🛑 存在 ${report.blockers.length} 项阻断问题（Blocker），需人工确认后继续`}`,
  );
  lines.push('');

  const renderSection = (title: string, items: Gate1Question[]) => {
    lines.push(`## ${title}（${items.length}）`);
    lines.push('');
    if (items.length === 0) {
      lines.push('_无_');
      lines.push('');
      return;
    }
    lines.push('| ID | 类别 | 目标 | 说明 | 确认结果 |');
    lines.push('| :--- | :--- | :--- | :--- | :--- |');
    for (const q of items) {
      const res = q.resolution ?? '_(待确认)_';
      lines.push(`| \`${q.id}\` | \`${q.category}\` | \`${q.target}\` | ${q.message} | ${res} |`);
    }
    lines.push('');
  };

  renderSection('一、阻断项（Blockers — 必须确认）', report.blockers);
  renderSection('二、预警项（Warnings — 建议复核）', report.warnings);
  renderSection('三、已确认项（Resolved）', report.resolvedQuestions);

  if (report.blockers.length > 0 || report.warnings.length > 0) {
    const template: Record<string, string> = {};
    for (const q of [...report.blockers, ...report.warnings]) {
      template[q.id] = '<请填写确认结果或立创C编号>';
    }
    lines.push('## 快速确认模板（`answers.json`）');
    lines.push('');
    lines.push('```json');
    lines.push(JSON.stringify(template, null, 2));
    lines.push('```');
    lines.push('');
    lines.push('填写后运行：`pdf2eda approve <design-spec.json> --answers answers.json`');
    lines.push('');
  }

  return lines.join('\n');
}

export function applyGate1Answers(
  spec: DesignSpec,
  answers: Record<string, string>,
): { updatedSpec: DesignSpec; report: SpecValidationReport } {
  const cloned: DesignSpec = structuredClone(spec);
  const initialReport = validateDesignSpec(cloned);

  const allQuestions = [
    ...initialReport.blockers,
    ...initialReport.warnings,
    ...initialReport.resolvedQuestions,
  ];

  const byId = new Map(cloned.humanReview.gate1OpenQuestions.map((q) => [q.id, q]));

  for (const q of allQuestions) {
    const ans = answers[q.id];
    if (ans && ans.trim().length > 0) {
      const trimmed = ans.trim();
      const updatedQ: Gate1Question = { ...q, resolution: trimmed };
      byId.set(q.id, updatedQ);

      // Auto-backfill LCSC C-ID if the human answered a MISSING_LCSC question with a valid C-ID
      if (q.category === 'MISSING_LCSC') {
        const lcscMatch = trimmed.toUpperCase().match(/\bC\d+\b/);
        if (lcscMatch) {
          const cid = lcscMatch[0];
          const comp = cloned.components.find((c) => c.designator === q.target);
          if (comp) comp.lcsc = cid;
          for (const bomItem of cloned.bom) {
            if (bomItem.designators.includes(q.target) && bomItem.lcsc === null) {
              bomItem.lcsc = cid;
            }
          }
        }
      }
    }
  }

  cloned.humanReview.gate1OpenQuestions = Array.from(byId.values());
  const report = validateDesignSpec(cloned);
  return { updatedSpec: cloned, report };
}
