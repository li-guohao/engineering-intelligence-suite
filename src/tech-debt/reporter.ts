import type { ScoringResult, ScoredDebtItem, CategoryStats, DebtSeverity } from './scorer.js';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ==================== 类型定义 ====================

export interface ReporterOptions {
  projectPath?: string;
  topN?: number;
  includeDetails?: boolean;
  outputFormat?: 'markdown' | 'json';
}

export interface Recommendation {
  priority: 'immediate' | 'short-term' | 'long-term';
  category: string;
  suggestion: string;
  expectedImprovement: string;
}

export interface TechDebtReporter {
  generate(scoringResult: ScoringResult, options?: ReporterOptions): string;
  saveToFile(scoringResult: ScoringResult, outputPath: string, options?: ReporterOptions): Promise<void>;
}

// ==================== 常量配置 ====================

const DEFAULT_OPTIONS: Required<ReporterOptions> = {
  projectPath: process.cwd(),
  topN: 20,
  includeDetails: true,
  outputFormat: 'markdown',
};

const HEALTH_LEVELS: Array<{ min: number; max: number; emoji: string; label: string; color: string }> = [
  { min: 90, max: 100, emoji: '🟢', label: 'Excellent', color: 'green' },
  { min: 70, max: 89, emoji: '🟡', label: 'Good', color: 'yellow' },
  { min: 50, max: 69, emoji: '🟠', label: 'Fair', color: 'orange' },
  { min: 0, max: 49, emoji: '🔴', label: 'Poor', color: 'red' },
];

const CATEGORY_META: Record<string, { icon: string; title: string }> = {
  complexity: { icon: '🔄', title: 'Code Complexity' },
  dependency: { icon: '🔗', title: 'Dependencies' },
  deadcode: { icon: '🗑️', title: 'Dead Code' },
};

const SEVERITY_LABELS: Record<DebtSeverity, string> = {
  critical: '🔴 Critical',
  high: '🟠 High',
  medium: '🟡 Medium',
  low: '🟢 Low',
};

const TYPE_ICONS: Record<string, string> = {
  complexity: '🔄',
  dependency: '🔗',
  deadcode: '🗑️',
};

// ==================== 工具函数 ====================

function formatNumber(value: number, decimals: number = 1): string {
  if (!Number.isFinite(value)) return '∞';
  return value.toFixed(decimals);
}

function getRelativePath(filePath: string, projectPath: string): string {
  try {
    const resolvedProject = path.resolve(projectPath);
    const resolvedFile = path.resolve(filePath);
    return path.relative(resolvedProject, resolvedFile);
  } catch {
    return filePath;
  }
}

function toVSCodeLink(filePath: string, line: number): string {
  const absolutePath = path.resolve(filePath);
  return `[${filePath}](file://${absolutePath}#L${line})`;
}

function formatROIBadge(roi: number): string {
  if (!Number.isFinite(roi)) return `**∞**`;
  if (roi > 5) return `<span style="color:green">**${formatNumber(roi)}**</span>`;
  if (roi >= 2) return `<span style="color:orange">**${formatNumber(roi)}**</span>`;
  return `<span style="color:red">**${formatNumber(roi)}**</span>`;
}

// ==================== 健康评分可视化 ====================

function generateHealthBadge(score: number): string {
  const clampedScore = Math.max(0, Math.min(100, score));
  const level = HEALTH_LEVELS.find((l) => clampedScore >= l.min && clampedScore <= l.max);

  if (!level) return `🔴 Unknown (${formatNumber(clampedScore, 0)}/100)`;

  const barLength = 20;
  const filledBars = Math.round((clampedScore / 100) * barLength);
  const emptyBars = barLength - filledBars;
  const progressBar = '█'.repeat(filledBars) + '░'.repeat(emptyBars);

  return `${level.emoji} **${level.label}** (${formatNumber(clampedScore, 0)}/100)\n\n[${progressBar}](${clampedScore}% complete)`;
}

function generateHealthOverview(score: number): string {
  const badge = generateHealthBadge(score);

  let advice = '';
  if (score >= 90) {
    advice = '项目健康度极佳，保持当前维护节奏即可。';
  } else if (score >= 70) {
    advice = '项目整体健康，建议关注高优先级债务项以防止恶化。';
  } else if (score >= 50) {
    advice = '项目存在明显技术债，建议制定专项清理计划。';
  } else {
    advice = '⚠️ 项目健康度堪忧，强烈建议立即启动技术债治理专项。';
  }

  return `${badge}\n\n> ${advice}`;
}

// ==================== 分类统计表格 ====================

interface CategoryReportSectionData {
  title: string;
  icon: string;
  count: number;
  totalImpact: number;
  totalCost: number;
  avgROI: number;
  severityBreakdown: Record<DebtSeverity, number>;
}

class CategoryReportSection {
  constructor(private data: CategoryReportSectionData) {}

  toMarkdown(): string {
    const { title, icon, count, totalImpact, totalCost, avgROI, severityBreakdown } = this.data;

    const header = `### ${icon} ${title} (${count} items, Impact: ${formatNumber(totalImpact)})\n`;
    const statsTable = `
| Metric | Value |
|--------|-------|
| Total Items | **${count}** |
| Total Impact | **${formatNumber(totalImpact)}** |
| Est. Fix Time | **${formatNumber(totalCost)} days** |
| Avg ROI | **${formatNumber(avgROI)}** |
`;

    const severityRows = Object.entries(severityBreakdown)
      .filter(([, count]) => count > 0)
      .map(([severity, cnt]) => `| ${SEVERITY_LABELS[severity as DebtSeverity] ?? severity} | ${cnt} |`)
      .join('\n');

    const severityTable = severityRows.length > 0
      ? `\n#### Severity Breakdown\n\n| Severity | Count |\n|----------|-------|\n${severityRows}\n`
      : '';

    return `${header}${statsTable}${severityTable}`;
  }
}

function buildCategorySections(categoryStats: CategoryStats[]): CategoryReportSection[] {
  return categoryStats.map((stat) => {
    const meta = CATEGORY_META[stat.category] ?? { icon: '❓', title: stat.category };
    return new CategoryReportSection({
      title: meta.title,
      icon: meta.icon,
      count: stat.count,
      totalImpact: stat.totalImpact,
      totalCost: stat.totalCost,
      avgROI: stat.avgROI,
      severityBreakdown: stat.severityBreakdown,
    });
  });
}

// ==================== Top N 详情表 ====================

function generateTopNTable(items: ScoredDebtItem[], topN: number, projectPath: string): string {
  const displayItems = items.slice(0, topN);

  if (displayItems.length === 0) {
    return '\n*No debt items found.*\n';
  }

  const header = `| Rank | Type | File | Description | Severity | Impact | Cost | ROI |
|------|------|------|-------------|----------|--------|------|-----|\n`;

  const rows = displayItems.map((item, index) => {
    const rank = index + 1;
    const typeIcon = TYPE_ICONS[item.debtType] ?? '❓';
    const relativePath = getRelativePath(item.file, projectPath);
    const fileLink = toVSCodeLink(relativePath, item.line);
    const severityLabel = SEVERITY_LABELS[item.severity] ?? item.severity;
    const roiBadge = formatROIBadge(item.roi);

    return `| ${rank} | ${typeIcon} | ${fileLink} | ${item.description} | ${severityLabel} | ${formatNumber(item.impactScore)} | ${formatNumber(item.fixCost)} | ${roiBadge} |`;
  }).join('\n');

  return `\n${header}${rows}\n`;
}

// ==================== 改进建议生成 ====================

function generateRecommendations(stats: CategoryStats[], healthScore: number): Recommendation[] {
  const recommendations: Recommendation[] = [];
  const totalItems = stats.reduce((sum, s) => sum + s.count, 0);

  for (const stat of stats) {
    const percentage = totalItems > 0 ? (stat.count / totalItems) * 100 : 0;

    // 复杂度过高检测
    if (stat.category === 'complexity' && percentage > 50) {
      recommendations.push({
        priority: 'immediate',
        category: 'complexity',
        suggestion: '代码复杂度债务占比过高（>50%），建议启动系统性重构计划。',
        expectedImprovement: '预计可提升健康评分 10-15 分，降低后续维护成本 30%+',
      });
    }

    // 循环依赖检测
    if (stat.category === 'dependency') {
      const circularCount = stat.severityBreakdown.critical ?? 0;
      if (circularCount > 3) {
        recommendations.push({
          priority: 'immediate',
          category: 'dependency',
          suggestion: `发现 ${circularCount} 个循环依赖问题，建议进行架构调整以解耦模块。`,
          expectedImprovement: '预计可消除潜在的运行时错误风险，提升构建速度 20%+',
        });
      }
    }

    // 死代码过多检测
    if (stat.category === 'deadcode' && stat.count > 20) {
      recommendations.push({
        priority: 'short-term',
        category: 'deadcode',
        suggestion: `发现 ${stat.count} 处死代码，建议组织一次"死代码清理周"。`,
        expectedImprovement: '预计可减少代码库体积 5-15%，提升代码导航效率',
      });
    }
  }

  // 低健康评分警告
  if (healthScore < 50) {
    recommendations.push({
      priority: 'immediate',
      category: 'overall',
      suggestion: '项目健康评分低于 50 分，建议立即启动技术债专项治理。',
      expectedImprovement: '通过系统化治理，预计 2-3 个迭代内可将评分提升至 70+',
    });
  }

  // 高影响低成本项目提示
  const highROIItems = stats.filter((s) => s.avgROI > 5);
  if (highROIItems.length > 0) {
    const categories = highROIItems.map((s) => CATEGORY_META[s.category]?.title ?? s.category).join('、');
    recommendations.push({
      priority: 'short-term',
      category: 'optimization',
      suggestion: `${categories} 类别的平均 ROI 较高（>5），建议优先处理这些高回报项。`,
      expectedImprovement: '投入产出比最优，可快速改善项目健康状况',
    });
  }

  // 按优先级排序：immediate → short-term → long-term
  const priorityOrder: Record<string, number> = { immediate: 0, 'short-term': 1, 'long-term': 2 };
  return recommendations.sort((a, b) => (priorityOrder[a.priority] ?? 99) - (priorityOrder[b.priority] ?? 99));
}

function formatRecommendations(recommendations: Recommendation[]): string {
  if (recommendations.length === 0) {
    return '\n*暂无具体建议，项目状态良好。*\n';
  }

  const priorityIcons: Record<string, string> = {
    immediate: '🚨',
    'short-term': '📋',
    'long-term': '📅',
  };

  const sections = recommendations.map((rec) => {
    const icon = priorityIcons[rec.priority] ?? '💡';
    return `#### ${icon} [${rec.priority.toUpperCase()}] ${rec.category}\n\n` +
      `- **建议**: ${rec.suggestion}\n` +
      `- **预期收益**: ${rec.expectedImprovement}\n`;
  }).join('\n');

  return `\n${sections}\n`;
}

// ==================== JSON 导出结构 ====================

interface JsonExportStructure {
  metadata: {
    generatedAt: string;
    projectPath: string;
    healthScore: number;
    healthLevel: string;
  };
  summary: {
    totalDebts: number;
    totalImpact: number;
    estimatedFixTimeDays: number;
    highestROIItem: {
      id: string;
      description: string;
      roi: number;
    } | null;
  };
  categoryStats: Array<{
    category: string;
    title: string;
    icon: string;
    count: number;
    totalImpact: number;
    totalCost: number;
    avgROI: number;
    severityBreakdown: Record<DebtSeverity, number>;
  }>;
  topItems: Array<{
    rank: number;
    type: string;
    file: string;
    line: number;
    description: string;
    severity: DebtSeverity;
    impactScore: number;
    fixCost: number;
    roi: number;
  }>;
  recommendations: Recommendation[];
}

function generateJsonExport(scoringResult: ScoringResult, options: Required<ReporterOptions>): string {
  const { healthScore, summary, categoryStats, topN } = scoringResult;
  const level = HEALTH_LEVELS.find((l) => healthScore >= l.min && healthScore <= l.max);

  const exportData: JsonExportStructure = {
    metadata: {
      generatedAt: new Date().toISOString(),
      projectPath: options.projectPath,
      healthScore,
      healthLevel: level?.label ?? 'Unknown',
    },
    summary: {
      totalDebts: summary.totalDebts,
      totalImpact: summary.totalImpact,
      estimatedFixTimeDays: summary.estimatedFixTime,
      highestROIItem: summary.highestROIItem
        ? {
            id: summary.highestROIItem.id,
            description: summary.highestROIItem.description,
            roi: summary.highestROIItem.roi,
          }
        : null,
    },
    categoryStats: categoryStats.map((stat) => {
      const meta = CATEGORY_META[stat.category] ?? { icon: '❓', title: stat.category };
      return {
        category: stat.category,
        title: meta.title,
        icon: meta.icon,
        count: stat.count,
        totalImpact: stat.totalImpact,
        totalCost: stat.totalCost,
        avgROI: stat.avgROI,
        severityBreakdown: stat.severityBreakdown,
      };
    }),
    topItems: topN.slice(0, options.topN).map((item, index) => ({
      rank: index + 1,
      type: item.debtType,
      file: getRelativePath(item.file, options.projectPath),
      line: item.line,
      description: item.description,
      severity: item.severity,
      impactScore: item.impactScore,
      fixCost: item.fixCost,
      roi: item.roi,
    })),
    recommendations: generateRecommendations(categoryStats, healthScore),
  };

  return JSON.stringify(exportData, null, 2);
}

// ==================== Markdown 报告生成 ====================

function generateMarkdownReport(scoringResult: ScoringResult, options: Required<ReporterOptions>): string {
  const { healthScore, summary, categoryStats, topN } = scoringResult;
  const timestamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });

  // 报告头部
  const header = `# 📊 Technical Debt Report

> Generated: ${timestamp}
> Project: ${options.projectPath}
> Health Score: ${formatNumber(healthScore, 0)}/100
`;

  // 执行摘要
  const execSummary = `## 🏥 Executive Summary

- **Total Debt Items**: ${summary.totalDebts}
- **Estimated Fix Time**: ${formatNumber(summary.estimatedFixTime)} days
- **Highest ROI Item**: ${summary.highestROIItem ? `${summary.highestROIItem.description} (ROI: ${formatNumber(summary.highestROIItem.roi)})` : 'N/A'}
`;

  // 健康概览
  const healthOverview = `## 📈 Health Overview\n\n${generateHealthOverview(healthScore)}\n`;

  // 分类统计
  const categorySections = buildCategorySections(categoryStats);
  const debtByCategory = categorySections.length > 0
    ? `## 🔍 Debt by Category\n\n${categorySections.map((section) => section.toMarkdown()).join('\n')}\n`
    : '## 🔍 Debt by Category\n\n*No categorized debt data available.*\n';

  // Top N 详情表
  const topNSection = options.includeDetails
    ? `## 🎯 Top ${options.topN} Priority Debts\n${generateTopNTable(topN, options.topN, options.projectPath)}`
    : '';

  // 改进建议
  const recommendations = generateRecommendations(categoryStats, healthScore);
  const recommendationSection = `## 💡 Recommendations\n${formatRecommendations(recommendations)}`;

  // 页脚
  const footer = '\n---\n*Report generated by Engineering Intelligence Suite*\n';

  return [
    header,
    execSummary,
    healthOverview,
    debtByCategory,
    topNSection,
    recommendationSection,
    footer,
  ].filter(Boolean).join('\n');
}

// ==================== 主报告生成器类 ====================

class DefaultTechDebtReporter implements TechDebtReporter {
  generate(scoringResult: ScoringResult, options?: ReporterOptions): string {
    // 参数防御性校验
    if (!scoringResult || typeof scoringResult !== 'object') {
      throw new Error('[TechDebtReporter] Invalid ScoringResult: must be a non-null object');
    }

    const opts = { ...DEFAULT_OPTIONS, ...options };

    if (opts.outputFormat === 'json') {
      return generateJsonExport(scoringResult, opts);
    }

    return generateMarkdownReport(scoringResult, opts);
  }

  async saveToFile(scoringResult: ScoringResult, outputPath: string, options?: ReporterOptions): Promise<void> {
    // 参数校验
    if (!outputPath || typeof outputPath !== 'string') {
      throw new Error('[TechDebtReporter] Invalid outputPath: must be a non-empty string');
    }

    const reportContent = this.generate(scoringResult, options);

    // 确保输出目录存在
    const outputDir = path.dirname(outputPath);
    try {
      await fs.promises.mkdir(outputDir, { recursive: true });
    } catch (mkdirError) {
      throw new Error(`[TechDebtReporter] Failed to create output directory: ${mkdirError instanceof Error ? mkdirError.message : String(mkdirError)}`);
    }

    // 写入文件
    try {
      await fs.promises.writeFile(outputPath, reportContent, 'utf-8');
    } catch (writeError) {
      throw new Error(`[TechDebtReporter] Failed to write report file: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
    }
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建技术债务报告生成器实例
 *
 * 将 TechDebtScorer 的评分结果转换为人类可读的报告，支持 Markdown 和 JSON 两种格式。
 * 报告包含：执行摘要、健康评分可视化（进度条）、分类统计表格、Top N 债务详情、
 * 改进建议等模块。
 *
 * @returns 技术债务报告生成器实例，提供 generate 和 saveToFile 方法
 * @example
 * ```ts
 * const reporter = createTechDebtReporter();
 *
 * // 生成 Markdown 报告字符串
 * const markdown = reporter.generate(scoringResult, {
 *   projectPath: './my-project',
 *   topN: 20,
 *   includeDetails: true,
 *   outputFormat: 'markdown',
 * });
 *
 * // 直接保存到文件
 * await reporter.saveToFile(scoringResult, './reports/tech-debt.md', {
 *   outputFormat: 'markdown',
 * });
 *
 * // 生成 JSON 格式（适合 CI/CD 集成）
 * const json = reporter.generate(scoringResult, { outputFormat: 'json' });
 * ```
 */
export function createTechDebtReporter(): TechDebtReporter {
  return new DefaultTechDebtReporter();
}
