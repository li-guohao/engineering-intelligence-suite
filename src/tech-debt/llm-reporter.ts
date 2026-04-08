import type { LLMProvider, ChatMessage } from '../shared/llm-provider.js';
import { createTechDebtReporter } from './reporter.js';
import type { ScoringResult } from './scorer.js';

const RECOMMENDATION_SYSTEM_PROMPT = `你是资深架构师和工程经理，基于技术债务分析提供个性化改进建议。

## 输出格式（严格 JSON）
{
  "recommendations": [
    {
      "priority": "immediate|short-term|long-term",
      "category": "complexity|dependency|dead-code|architecture|testing|documentation|performance|security",
      "title": "简短标题",
      "description": "详细描述",
      "expectedImprovement": "预期改进效果（量化）",
      "effortEstimate": "工作量（如\"2-3天\"）",
      "affectedFiles": ["文件路径"]
    }
  ],
  "overallStrategy": "整体治理策略（2-3句话）",
  "quickWins": [{"description": "快速见效项"}],
  "risks": [{"risk": "风险", "mitigation": "缓解措施"}]
}
建议要具体，避免泛泛而谈。只输出 JSON。`;

interface LLMRecRaw {
  recommendations: Array<{
    priority: string;
    category: string;
    title: string;
    description: string;
    expectedImprovement: string;
    effortEstimate: string;
    affectedFiles: string[];
  }>;
  overallStrategy: string;
  quickWins: Array<{ description: string }>;
  risks: Array<{ risk: string; mitigation: string }>;
}

export interface LLMReporterOptions {
  llm?: LLMProvider;
  fallbackToRuleEngine?: boolean;
  projectPath?: string;
  topN?: number;
  includeDetails?: boolean;
  outputFormat?: 'markdown' | 'json';
}

export class LLMTechDebtReporter {
  private baseReporter = createTechDebtReporter();
  private llm: LLMProvider | null;

  constructor(options: LLMReporterOptions = {}) {
    this.llm = options.llm ?? null;
  }

  generate(scoringResult: ScoringResult, options: LLMReporterOptions = {}): string {
    if (!this.llm && !options.llm) {
      return this.baseReporter.generate(scoringResult, { projectPath: options.projectPath, topN: options.topN, includeDetails: options.includeDetails, outputFormat: options.outputFormat });
    }

    const provider = options.llm ?? this.llm!;
    const baseReport = this.baseReporter.generate(scoringResult, { projectPath: options.projectPath, topN: options.topN, includeDetails: options.includeDetails, outputFormat: options.outputFormat });

    try {
      const llmSection = this.getLLMRecommendations(scoringResult, provider);
      return baseReport + '\n\n---\n\n' + `## 🤖 AI-Enhanced Recommendations\n\n${llmSection}`;
    } catch {
      if (options.fallbackToRuleEngine !== false) {
        return baseReport;
      }
      throw new Error('LLM failed and fallback disabled');
    }
  }

  private async getLLMRecommendations(result: ScoringResult, provider: LLMProvider): Promise<string> {
    const contextText = this.formatForLLM(result);

    const messages: ChatMessage[] = [
      { role: 'system', content: RECOMMENDATION_SYSTEM_PROMPT },
      { role: 'user', content: contextText },
    ];

    try {
      const raw = await provider.chatJSON<LLMRecRaw>(messages, {
        temperature: 0.4,
        maxTokens: 3000,
        responseFormat: 'json_object',
      });
      return this.formatRecommendations(raw);
    } catch {
      return '';
    }
  }

  private formatForLLM(result: ScoringResult): string {
    const parts: string[] = [];

    parts.push(`## 健康评分: ${result.healthScore}/100`);
    parts.push(`总债务: ${result.summary.totalDebts}`);
    parts.push(`总影响: ${result.summary.totalImpact.toFixed(1)}`);
    parts.push(`预计修复: ${result.summary.estimatedFixTime.toFixed(1)} 天`);

    parts.push('\n## Top 10 高优先级');
    result.topN.slice(0, 10).forEach((item, i) => {
      parts.push(`${i + 1}. [${item.type}] ${item.file}:${item.line} — ${item.description}`);
      parts.push(`   严重度: ${item.severity}, ROI: ${item.roi.toFixed(2)}, 影响: ${item.impactScore.toFixed(1)}, 成本: ${item.fixCost.toFixed(1)}天`);
    });

    parts.push('\n## 分类统计');
    result.categoryStats.forEach((cat) => {
      parts.push(`- ${cat.category}: ${cat.count} 项, 总影响 ${cat.totalImpact.toFixed(1)}, 平均ROI ${cat.avgROI.toFixed(2)}`);
    });

    return parts.join('\n');
  }

  private formatRecommendations(raw: LLMRecRaw): string {
    const lines: string[] = [];

    lines.push(`### 整体策略\n\n${raw.overallStrategy}\n`);

    if (raw.quickWins.length > 0) {
      lines.push('### 快速见效 🚀\n');
      raw.quickWins.forEach((q) => lines.push(`- ${q.description}`));
      lines.push('');
    }

    lines.push('### 详细建议\n');

    const priorityOrder: Record<string, number> = { immediate: 0, 'short-term': 1, 'long-term': 2 };
    const sorted = [...raw.recommendations].sort(
      (a, b) => (priorityOrder[a.priority] ?? 99) - (priorityOrder[b.priority] ?? 99),
    );

    sorted.forEach((rec) => {
      const icon = rec.priority === 'immediate' ? '🚨' : rec.priority === 'short-term' ? '📋' : '📅';
      lines.push(`#### ${icon} [${rec.priority.toUpperCase()}] ${rec.title}\n`);
      lines.push(`- **类别**: ${rec.category}`);
      lines.push(`- **描述**: ${rec.description}`);
      lines.push(`- **预期收益**: ${rec.expectedImprovement}`);
      lines.push(`- **工作量**: ${rec.effortEstimate}`);
      if (rec.affectedFiles.length > 0) {
        lines.push(`- **涉及文件**: ${rec.affectedFiles.slice(0, 5).join(', ')}`);
      }
      lines.push('');
    });

    if (raw.risks.length > 0) {
      lines.push('### ⚠️ 风险提示\n');
      raw.risks.forEach((r) => lines.push(`- **${r.risk}**: ${r.mitigation}`));
      lines.push('');
    }

    return lines.join('\n');
  }

  async saveToFile(scoringResult: ScoringResult, outputPath: string, options: LLMReporterOptions = {}): Promise<void> {
    const reportContent = this.generate(scoringResult, options);

    const { promises: fsPromises } = await import('node:fs');
    const path = await import('node:path').then((m) => m.default);

    const outputDir = path.dirname(outputPath);
    await fsPromises.mkdir(outputDir, { recursive: true });
    await fsPromises.writeFile(outputPath, reportContent, 'utf-8');
  }
}

export function createLLMTechDebtReporter(options?: LLMReporterOptions): LLMTechDebtReporter {
  return new LLMTechDebtReporter(options);
}
