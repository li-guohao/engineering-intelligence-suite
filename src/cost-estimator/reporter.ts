import { promises as fs } from 'fs';
import * as path from 'path';
import type { TaskEstimate, ProjectEstimate } from './calculator.js';
import type { SubTaskType, ParsedSubTask } from './parser.js';

// ==================== 核心接口定义 ====================

export interface CostReporterOptions {
  requirementSummary?: string;
  includeDetails?: boolean;
  outputFormat?: 'markdown' | 'json';
  riskThreshold?: number;
  currencySymbol?: string;
  dailyRate?: number;
}

export interface RiskyTask {
  taskId: string;
  title: string;
  uncertaintyScore: number;
  varianceRatio: number;
  isOnCriticalPath: boolean;
  riskFactors: string[];
}

export interface RiskAssessment {
  overallRiskLevel: 'low' | 'medium' | 'high' | 'critical';
  highRiskTasks: RiskyTask[];
  recommendations: string[];
  varianceCoefficient: number;
}

export interface GitHubIssue {
  title: string;
  body: string;
  labels: string[];
  assignees?: string[];
  milestone?: string;
}

export interface GitHubIssuesOptions {
  repoOwner?: string;
  repoName?: string;
  prefix?: string;
  includeEstimates?: boolean;
}

export interface CostEstimatorReporter {
  generate(estimateResult: ProjectEstimate, taskEstimates: TaskEstimate[], options?: CostReporterOptions): string;
  saveToFile(estimateResult: ProjectEstimate, taskEstimates: TaskEstimate[], outputPath: string, options?: CostReporterOptions): Promise<void>;
}

// ==================== 默认配置 ====================

const DEFAULT_OPTIONS: Required<CostReporterOptions> = {
  requirementSummary: '',
  includeDetails: true,
  outputFormat: 'markdown',
  riskThreshold: 3,
  currencySymbol: '',
  dailyRate: 0,
} as const;

// ==================== 数值格式化工具 ====================
// 统一数值输出格式，避免报告中出现过长的小数位

function fmt(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return 'N/A';
  const rounded = Math.round(value * Math.pow(10, decimals)) / Math.pow(10, decimals);
  return rounded.toFixed(decimals);
}

function fmtPercent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(100, value)))}%`;
}

function formatCost(days: number, symbol: string, rate: number): string {
  if (rate <= 0) return '';
  const cost = days * rate;
  return ` (${symbol}${fmt(cost)})`;
}

// ==================== 任务类型中文映射 ====================

const TASK_TYPE_LABELS: Record<SubTaskType, string> = {
  setup: '环境搭建',
  'schema-change': '数据库变更',
  'api-endpoint': 'API 接口',
  'business-logic': '业务逻辑',
  'ui-component': 'UI 组件',
  integration: '集成对接',
  testing: '测试验证',
  documentation: '文档编写',
  deployment: '部署发布',
};

// ==================== 风险评估模块 ====================
// 基于任务估算数据的统计特征识别高风险项
// 判定规则：
//   - 不确定度 >= 4 → 高风险（基于 stdDev 的相对大小）
//   - P/O 比值 > 3 → 变异系数过大（悲观与乐观估计差距悬殊）
//   - 关键路径 + 高不确定度 → 极高风险（阻塞整体进度）

export function assessRisk(taskEstimates: TaskEstimate[], criticalPath: string[] = [], threshold = 3): RiskAssessment {
  const safeTasks = Array.isArray(taskEstimates) ? taskEstimates : [];
  const criticalSet = new Set(criticalPath);

  if (safeTasks.length === 0) {
    return {
      overallRiskLevel: 'low',
      highRiskTasks: [],
      recommendations: ['暂无任务数据，无法进行风险评估'],
      varianceCoefficient: 0,
    };
  }

  // 计算总体变异系数 CV = σ_total / E_total
  const totalExpected = safeTasks.reduce((sum, t) => sum + t.expected, 0);
  const totalStdDev = Math.sqrt(safeTasks.reduce((sum, t) => sum + t.stdDev * t.stdDev, 0));
  const varianceCoefficient = totalExpected > 0 ? totalStdDev / totalExpected : 0;

  // 逐任务风险扫描
  const highRiskTasks: RiskyTask[] = [];

  for (let i = 0; i < safeTasks.length; i += 1) {
    const task = safeTasks[i]!;
    const riskFactors: string[] = [];

    // 不确定度得分：stdDev 相对于 expected 的比值，放大到 0-5 分制
    const uncertaintyScore = task.expected > 0
      ? Math.round((task.stdDev / task.expected) * 10)
      : task.stdDev > 0 ? 5 : 0;

    // P/O 变异比
    const varianceRatio = task.optimistic > 0
      ? Math.round((task.pessimistic / task.optimistic) * 100) / 100
      : Infinity;

    // 规则 1：不确定度超过阈值
    if (uncertaintyScore >= threshold) {
      riskFactors.push(`不确定度过高 (${uncertaintyScore} >= ${threshold})`);
    }

    // 规则 2：P/O 比值过大
    if (varianceRatio > 3) {
      riskFactors.push(`乐观/悲观差距过大 (P/O = ${varianceRatio})`);
    }

    // 规则 3：关键路径上的高不确定任务
    const isOnCriticalPath = criticalSet.has(task.taskId);
    if (isOnCriticalPath && uncertaintyScore >= 2) {
      riskFactors.push('位于关键路径上且存在不确定性');
    }

    if (riskFactors.length > 0) {
      highRiskTasks.push({
        taskId: task.taskId,
        title: task.taskId,
        uncertaintyScore,
        varianceRatio: Number.isFinite(varianceRatio) ? varianceRatio : 0,
        isOnCriticalPath,
        riskFactors,
      });
    }
  }

  // 按不确定度降序排列
  highRiskTasks.sort((a, b) => b.uncertaintyScore - a.uncertaintyScore);

  // 综合风险等级判定
  let overallRiskLevel: RiskAssessment['overallRiskLevel'] = 'low';

  if (varianceCoefficient > 0.5 || highRiskTasks.some((t) => t.uncertaintyScore >= 4 && t.isOnCriticalPath)) {
    overallRiskLevel = 'critical';
  } else if (varianceCoefficient > 0.3 || highRiskTasks.length >= 3) {
    overallRiskLevel = 'high';
  } else if (varianceCoefficient > 0.15 || highRiskTasks.length >= 1) {
    overallRiskLevel = 'medium';
  }

  // 基于数据生成改进建议
  const recommendations: string[] = [];

  if (highRiskTasks.length > 0) {
    recommendations.push(`重点关注 ${highRiskTasks.length} 个高风险任务，建议拆分或增加技术预研`);
  }

  if (varianceCoefficient > 0.3) {
    recommendations.push('整体估算方差较大，建议对需求做进一步澄清以收窄估算范围');
  }

  if (criticalPath.length > 0 && highRiskTasks.some((t) => t.isOnCriticalPath)) {
    recommendations.push('关键路径上存在高风险任务，考虑安排有经验的开发者或增加缓冲时间');
  }

  if (safeTasks.some((t) => t.pessimistic / t.optimistic > 4)) {
    recommendations.push('部分任务 P/O 比值过高，建议使用区间估算替代单点估算');
  }

  if (recommendations.length === 0) {
    recommendations.push('当前估算质量良好，建议按计划推进并在迭代中持续跟踪实际耗时');
  }

  return {
    overallRiskLevel,
    highRiskTasks,
    recommendations,
    varianceCoefficient: Math.round(varianceCoefficient * 100) / 100,
  };
}

// ==================== 按任务类型分组汇总 ====================

interface TypeGroupSummary {
  type: SubTaskType;
  label: string;
  count: number;
  totalOptimistic: number;
  totalLikely: number;
  totalPessimistic: number;
  totalExpected: number;
  avgStdDev: number;
}

function groupByType(taskEstimates: TaskEstimate[], parsedSubTasks?: ParsedSubTask[]): TypeGroupSummary[] {
  const safeTasks = Array.isArray(taskEstimates) ? taskEstimates : [];
  const subTaskMap = new Map<string, ParsedSubTask>();

  if (Array.isArray(parsedSubTasks)) {
    for (let i = 0; i < parsedSubTasks.length; i += 1) {
      const st = parsedSubTasks[i]!;
      subTaskMap.set(st.id ?? '', st);
    }
  }

  const groupMap = new Map<SubTaskType, {
    count: number;
    totalOptimistic: number;
    totalLikely: number;
    totalPessimistic: number;
    totalExpected: number;
    sumStdDev: number;
  }>();

  for (let i = 0; i < safeTasks.length; i += 1) {
    const task = safeTasks[i]!;

    // 尝试从 ParsedSubTask 获取类型，否则从 description 启发式推断
    let taskType: SubTaskType = 'business-logic';
    const parsed = subTaskMap.get(task.taskId);

    if (parsed?.type) {
      taskType = parsed.type;
    } else {
      taskType = inferTypeFromTaskId(task.taskId);
    }

    const existing = groupMap.get(taskType) ?? {
      count: 0,
      totalOptimistic: 0,
      totalLikely: 0,
      totalPessimistic: 0,
      totalExpected: 0,
      sumStdDev: 0,
    };

    existing.count += 1;
    existing.totalOptimistic += task.optimistic;
    existing.totalLikely += task.likely;
    existing.totalPessimistic += task.pessimistic;
    existing.totalExpected += task.expected;
    existing.sumStdDev += task.stdDev;

    groupMap.set(taskType, existing);
  }

  const summaries: TypeGroupSummary[] = [];

  for (const [type, data] of groupMap.entries()) {
    summaries.push({
      type,
      label: TASK_TYPE_LABELS[type] ?? type,
      count: data.count,
      totalOptimistic: Math.round(data.totalOptimistic * 100) / 100,
      totalLikely: Math.round(data.totalLikely * 100) / 100,
      totalPessimistic: Math.round(data.totalPessimistic * 100) / 100,
      totalExpected: Math.round(data.totalExpected * 100) / 100,
      avgStdDev: data.count > 0 ? Math.round((data.sumStdDev / data.count) * 100) / 100 : 0,
    });
  }

  // 按 expected 降序排列
  summaries.sort((a, b) => b.totalExpected - a.totalExpected);

  return summaries;
}

// ==================== 从 taskId 启发式推断任务类型 ====================
// 当缺少 ParsedSubTask 数据时作为降级方案

function inferTypeFromTaskId(taskId: string): SubTaskType {
  const id = taskId.toLowerCase();

  if (id.includes('setup') || id.includes('env') || id.includes('init')) return 'setup';
  if (id.includes('schema') || id.includes('db') || id.includes('migration')) return 'schema-change';
  if (id.includes('api') || id.includes('endpoint') || id.includes('route')) return 'api-endpoint';
  if (id.includes('ui') || id.includes('component') || id.includes('page')) return 'ui-component';
  if (id.includes('integration') || id.includes('integrate')) return 'integration';
  if (id.includes('test') || id.includes('spec')) return 'testing';
  if (id.includes('doc') || id.includes('readme')) return 'documentation';
  if (id.includes('deploy') || id.includes('ci')) return 'deployment';

  return 'business-logic';
}

// ==================== Markdown 报告生成器 ====================

function generateMarkdownReport(
  estimateResult: ProjectEstimate,
  taskEstimates: TaskEstimate[],
  options: Required<CostReporterOptions>,
  parsedSubTasks?: ParsedSubTask[],
): string {
  const lines: string[] = [];

  // ---- 头部 ----
  lines.push('# 📋 Cost Estimation Report');
  lines.push('');
  lines.push(`> Generated: ${new Date().toISOString().replace('T', ' ').slice(0, 19)}`);
  lines.push(`> Requirement: ${options.requirementSummary || '(未提供)'}`);

  // 置信度计算：基于标准差相对于期望值的比例
  const confidenceValue = estimateResult.totalExpected > 0
    ? Math.max(0, Math.min(100,
        100 - (estimateResult.totalStdDev / estimateResult.totalExpected) * 100
      ))
    : 0;

  lines.push(`> Confidence Level: ${fmtPercent(confidenceValue)}`);
  lines.push('');

  // ---- Executive Summary ----
  lines.push('## 📊 Executive Summary');
  lines.push('');
  lines.push('| Metric | Value |');
  lines.push('|--------|-------|');

  const parallelismPotential = estimateResult.parallelismFactor > 0
    ? Math.round((1 - estimateResult.parallelismFactor) * 100)
    : 0;

  lines.push(`| Total Sub-Tasks | ${taskEstimates.length} |`);
  lines.push(`| Optimistic Estimate | ${fmt(estimateResult.totalOptimistic)} days${formatCost(estimateResult.totalOptimistic, options.currencySymbol, options.dailyRate)} |`);
  lines.push(`| Most Likely Estimate | ${fmt(estimateResult.totalLikely)} days${formatCost(estimateResult.totalLikely, options.currencySymbol, options.dailyRate)} |`);
  lines.push(`| Pessimistic Estimate | ${fmt(estimateResult.totalPessimistic)} days${formatCost(estimateResult.totalPessimistic, options.currencySymbol, options.dailyRate)} |`);
  lines.push(`| **Expected (PERT)** | **${fmt(estimateResult.totalExpected)} days**${formatCost(estimateResult.totalExpected, options.currencySymbol, options.dailyRate)} |`);
  lines.push(`| Standard Deviation (σ) | ${fmt(estimateResult.totalStdDev)} days |`);
  lines.push(`| 95% Confidence Interval | [${fmt(estimateResult.confidenceInterval[0])}, ${fmt(estimateResult.confidenceInterval[1])}] days |`);
  lines.push(`| Critical Path Tasks | ${estimateResult.criticalPath.length} |`);
  lines.push(`| Parallelism Potential | ${parallelismPotential}% |`);

  if (options.dailyRate > 0) {
    const expectedCost = estimateResult.adjustedTotalExpected * options.dailyRate;
    lines.push(`| Adjusted Total (with parallelism) | ${fmt(estimateResult.adjustedTotalExpected)} days (${options.currencySymbol}${fmt(expectedCost)}) |`);
  } else {
    lines.push(`| Adjusted Total (with parallelism) | ${fmt(estimateResult.adjustedTotalExpected)} days |`);
  }

  lines.push('');

  // ---- Estimation Breakdown ----
  lines.push('## 🔍 Estimation Breakdown');
  lines.push('');

  // By Task Type
  const typeGroups = groupByType(taskEstimates, parsedSubTasks);

  lines.push('### By Task Type');
  lines.push('');
  lines.push('| Type | Count | Optimistic | Likely | Pessimistic | Expected | Avg σ |');
  lines.push('|------|-------|------------|--------|-------------|----------|-------|');

  for (let i = 0; i < typeGroups.length; i += 1) {
    const g = typeGroups[i]!;
    lines.push(`| ${g.label} | ${g.count} | ${fmt(g.totalOptimistic)} | ${fmt(g.totalLikely)} | ${fmt(g.totalPessimistic)} | ${fmt(g.totalExpected)} | ${fmt(g.avgStdDev)} |`);
  }

  lines.push('');

  // Critical Path
  lines.push('### Critical Path');
  lines.push('');

  if (estimateResult.criticalPath.length === 0) {
    lines.push('> ⚠️ 未检测到关键路径（可能无依赖关系或数据不足）');
  } else {
    lines.push('关键路径决定了项目的最短完成时间，以下任务不可并行：');
    lines.push('');
    lines.push('| # | Task ID | Expected (days) | Cumulative |');
    lines.push('|---|---------|----------------|------------|');

    let cumulative = 0;
    for (let i = 0; i < estimateResult.criticalPath.length; i += 1) {
      const cpTaskId = estimateResult.criticalPath[i]!;
      const task = taskEstimates.find((t) => t.taskId === cpTaskId);
      cumulative += task?.expected ?? 0;
      const taskTitle = findTaskTitle(cpTaskId, parsedSubTasks);
      lines.push(`| ${i + 1} | ${taskTitle || cpTaskId} | ${fmt(task?.expected ?? 0)} | ${fmt(cumulative)} |`);
    }
  }

  lines.push('');

  // Full Task List
  if (options.includeDetails) {
    lines.push('### Full Task List');
    lines.push('');
    lines.push('| ID | Task | Type | O | M | P | Expected | σ | CI |');
    lines.push('|----|------|------|---|---|---|----------|-----|----|');

    for (let i = 0; i < taskEstimates.length; i += 1) {
      const task = taskEstimates[i]!;
      const taskInfo = getTaskInfo(task, parsedSubTasks);
      const ciStr = `[${fmt(task.confidenceInterval[0])}, ${fmt(task.confidenceInterval[1])}]`;
      lines.push(`| ${task.taskId} | ${taskInfo.title} | ${taskInfo.typeLabel} | ${fmt(task.optimistic)} | ${fmt(task.likely)} | ${fmt(task.pessimistic)} | ${fmt(task.expected)} | ${fmt(task.stdDev)} | ${ciStr} |`);
    }

    lines.push('');
  }

  // ---- Risk Assessment ----
  lines.push('## ⚠️ Risk Assessment');
  lines.push('');

  const riskAssessment = assessRisk(taskEstimates, estimateResult.criticalPath, options.riskThreshold);

  // 整体风险等级指示器
  const riskEmoji: Record<string, string> = {
    low: '🟢',
    medium: '🟡',
    high: '🟠',
    critical: '🔴',
  };

  lines.push(`**Overall Risk Level:** ${riskEmoji[riskAssessment.overallRiskLevel] ?? ''} ${riskAssessment.overallRiskLevel.toUpperCase()}`);
  lines.push(`**Variance Coefficient (CV):** ${fmt(riskAssessment.varianceCoefficient)}`);
  lines.push('');

  // High Uncertainty Tasks
  lines.push(`### High Uncertainty Tasks${options.riskThreshold > 0 ? `（阈值 > ${options.riskThreshold}）` : ''}`);
  lines.push('');

  if (riskAssessment.highRiskTasks.length === 0) {
    lines.push('> ✅ 所有任务的不确定度在可控范围内');
  } else {
    lines.push('| Task | Uncertainty | Var Ratio | On Critical Path | Risk Factors |');
    lines.push('|------|-------------|-----------|-----------------|-------------|');

    for (let i = 0; i < riskAssessment.highRiskTasks.length; i += 1) {
      const rt = riskAssessment.highRiskTasks[i]!;
      const cpFlag = rt.isOnCriticalPath ? '⚠️ Yes' : 'No';
      lines.push(`| ${rt.title} | ${rt.uncertaintyScore} | ${fmt(rt.varianceRatio)} | ${cpFlag} | ${rt.riskFactors.join('; ')} |`);
    }
  }

  lines.push('');

  // Key Dependencies (文本可视化)
  lines.push('### Key Dependencies');
  lines.push('');
  renderDependencyVisualization(lines, taskEstimates, parsedSubTasks);
  lines.push('');

  // ---- Recommendations ----
  lines.push('## 💡 Recommendations');
  lines.push('');

  for (let i = 0; i < riskAssessment.recommendations.length; i += 1) {
    lines.push(`${i + 1}. ${riskAssessment.recommendations[i]!}`);
  }

  lines.push('');

  // ---- Footer ----
  lines.push('---');
  lines.push(`*Report generated by Cost Estimator Reporter*`);

  return lines.join('\n');
}

// ==================== 辅助函数：获取任务标题和类型信息 ====================

interface TaskDisplayInfo {
  title: string;
  typeLabel: string;
}

function findTaskTitle(taskId: string, parsedSubTasks?: ParsedSubTask[]): string {
  if (!Array.isArray(parsedSubTasks)) return taskId;

  const found = parsedSubTasks.find((st) => st.id === taskId);
  return found?.title ?? taskId;
}

function getTaskInfo(task: TaskEstimate, parsedSubTasks?: ParsedSubTask[]): TaskDisplayInfo {
  let title = task.taskId;
  let typeLabel = '-';

  if (Array.isArray(parsedSubTasks)) {
    const found = parsedSubTasks.find((st) => st.id === task.taskId);
    if (found) {
      title = found.title || task.taskId;
      typeLabel = TASK_TYPE_LABELS[found.type] ?? found.type;
    }
  }

  if (typeLabel === '-') {
    typeLabel = TASK_TYPE_LABELS[inferTypeFromTaskId(task.taskId)] ?? '-';
  }

  return { title, typeLabel };
}

// ==================== 依赖关系文本可视化 ====================

function renderDependencyVisualization(lines: string[], _taskEstimates: TaskEstimate[], parsedSubTasks?: ParsedSubTask[]): void {
  if (!Array.isArray(parsedSubTasks) || parsedSubTasks.length === 0) {
    lines.push('> 无依赖关系数据可用');
    return;
  }

  // 收集有依赖的任务
  const tasksWithDeps = parsedSubTasks.filter((st) => st.dependencies && st.dependencies.length > 0);

  if (tasksWithDeps.length === 0) {
    lines.push('> 任务间无显式依赖关系');
    return;
  }

  lines.push('```text');

  for (let i = 0; i < tasksWithDeps.length; i += 1) {
    const task = tasksWithDeps[i]!;
    const depStr = task.dependencies.map((depId) => {
      const depTask = parsedSubTasks.find((st) => st.id === depId);
      return depTask?.title ?? depId;
    }).join(', ');

    lines.push(`${task.title || task.id}`);
    lines.push(`  └─ depends on: ${depStr}`);
  }

  lines.push('```');
}

// ==================== JSON 报告生成器 ====================

function generateJsonReport(
  estimateResult: ProjectEstimate,
  taskEstimates: TaskEstimate[],
  options: Required<CostReporterOptions>,
  parsedSubTasks?: ParsedSubTask[],
): string {
  const confidenceValue = estimateResult.totalExpected > 0
    ? Math.max(0, Math.min(100,
        100 - (estimateResult.totalStdDev / estimateResult.totalExpected) * 100
      ))
    : 0;

  const riskAssessment = assessRisk(taskEstimates, estimateResult.criticalPath, options.riskThreshold);
  const typeGroups = groupByType(taskEstimates, parsedSubTasks);

  const report = {
    meta: {
      generatedAt: new Date().toISOString(),
      requirementSummary: options.requirementSummary || null,
      confidenceLevel: Math.round(confidenceValue * 100) / 100,
      outputFormat: 'json' as const,
    },
    executiveSummary: {
      totalSubTasks: taskEstimates.length,
      optimistic: estimateResult.totalOptimistic,
      likely: estimateResult.totalLikely,
      pessimistic: estimateResult.totalPessimistic,
      expected: estimateResult.totalExpected,
      stdDev: estimateResult.totalStdDev,
      confidenceInterval: estimateResult.confidenceInterval,
      criticalPathCount: estimateResult.criticalPath.length,
      parallelismPotential: estimateResult.parallelismFactor > 0
        ? Math.round((1 - estimateResult.parallelismFactor) * 100)
        : 0,
      adjustedTotalExpected: estimateResult.adjustedTotalExpected,
      costEstimate: options.dailyRate > 0 ? {
        currencySymbol: options.currencySymbol,
        dailyRate: options.dailyRate,
        optimisticCost: Math.round(estimateResult.totalOptimistic * options.dailyRate * 100) / 100,
        likelyCost: Math.round(estimateResult.totalLikely * options.dailyRate * 100) / 100,
        pessimisticCost: Math.round(estimateResult.totalPessimistic * options.dailyRate * 100) / 100,
        expectedCost: Math.round(estimateResult.totalExpected * options.dailyRate * 100) / 100,
        adjustedCost: Math.round(estimateResult.adjustedTotalExpected * options.dailyRate * 100) / 100,
      } : null,
    },
    breakdownByType: typeGroups.map((g) => ({
      type: g.type,
      label: g.label,
      count: g.count,
      optimistic: g.totalOptimistic,
      likely: g.totalLikely,
      pessimistic: g.totalPessimistic,
      expected: g.totalExpected,
      avgStdDev: g.avgStdDev,
    })),
    criticalPath: estimateResult.criticalPath.map((cpId) => {
      const task = taskEstimates.find((t) => t.taskId === cpId);
      return {
        taskId: cpId,
        title: findTaskTitle(cpId, parsedSubTasks),
        expected: task?.expected ?? 0,
      };
    }),
    taskList: options.includeDetails ? taskEstimates.map((task) => ({
      ...task,
      displayInfo: getTaskInfo(task, parsedSubTasks),
    })) : undefined,
    riskAssessment,
  };

  return JSON.stringify(report, null, 2);
}

// ==================== 主报告器类 ====================

class DefaultCostEstimatorReporter implements CostEstimatorReporter {
  generate(
    estimateResult: ProjectEstimate,
    taskEstimates: TaskEstimate[],
    options?: CostReporterOptions,
    parsedSubTasks?: ParsedSubTask[],
  ): string {
    // 参数防御性校验
    if (!estimateResult || typeof estimateResult !== 'object') {
      throw new Error('generate(): estimateResult 必须为有效的 ProjectEstimate 对象');
    }

    const safeTasks = Array.isArray(taskEstimates) ? taskEstimates : [];
    const config: Required<CostReporterOptions> = { ...DEFAULT_OPTIONS, ...options };

    // 空数据优雅降级
    if (safeTasks.length === 0 && estimateResult.totalExpected === 0) {
      if (config.outputFormat === 'json') {
        return JSON.stringify({
          meta: { generatedAt: new Date().toISOString(), warning: 'No estimation data provided' },
          executiveSummary: null,
          breakdownByType: [],
          criticalPath: [],
          taskList: [],
          riskAssessment: assessRisk([], [], config.riskThreshold),
        }, null, 2);
      }

      return [
        '# 📋 Cost Estimation Report',
        '',
        '> ⚠️ 警告：未提供有效的估算数据',
        '',
        '请确保传入有效的 `ProjectEstimate` 和 `TaskEstimate[]` 参数。',
        '',
        `---`,
        `*Generated at ${new Date().toISOString()}*`,
      ].join('\n');
    }

    if (config.outputFormat === 'json') {
      return generateJsonReport(estimateResult, safeTasks, config, parsedSubTasks);
    }

    return generateMarkdownReport(estimateResult, safeTasks, config, parsedSubTasks);
  }

  async saveToFile(
    estimateResult: ProjectEstimate,
    taskEstimates: TaskEstimate[],
    outputPath: string,
    options?: CostReporterOptions,
    parsedSubTasks?: ParsedSubTask[],
  ): Promise<void> {
    // 参数防御
    if (!outputPath || typeof outputPath !== 'string') {
      throw new Error('saveToFile(): outputPath 必须为非空字符串');
    }

    const config: Required<CostReporterOptions> = { ...DEFAULT_OPTIONS, ...options };
    const content = this.generate(estimateResult, taskEstimates, config, parsedSubTasks);

    // 确保目标目录存在
    const dir = path.dirname(outputPath);

    try {
      await fs.mkdir(dir, { recursive: true });
    } catch (mkdirError) {
      const err = mkdirError as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') {
        throw new Error(`saveToFile(): 无法创建目录 "${dir}" - ${(err as Error).message}`);
      }
    }

    try {
      await fs.writeFile(outputPath, content, 'utf-8');
    } catch (writeError) {
      throw new Error(`saveToFile(): 写入文件失败 "${outputPath}" - ${(writeError as Error).message}`);
    }
  }
}

// ==================== GitHub Issues 导出功能 ====================
// 将任务估算结果转换为 GitHub Issue 格式
// 每个 TaskEstimate 对应一个 Issue，body 中嵌入 PERT 估算数据

export function exportAsGitHubIssues(
  taskEstimates: TaskEstimate[],
  options?: GitHubIssuesOptions,
  parsedSubTasks?: ParsedSubTask[],
): GitHubIssue[] {
  const safeTasks = Array.isArray(taskEstimates) ? taskEstimates : [];
  const opts = {
    prefix: '[EST] ',
    includeEstimates: true,
    ...options,
  };

  if (safeTasks.length === 0) {
    return [];
  }

  const issues: GitHubIssue[] = [];

  for (let i = 0; i < safeTasks.length; i += 1) {
    const task = safeTasks[i]!;
    const taskInfo = getTaskInfo(task, parsedSubTasks);

    // 根据 expected 工时推断 size label
    const sizeLabel = task.expected <= 1 ? 'size:XS'
      : task.expected <= 2 ? 'size:S'
        : task.expected <= 3 ? 'size:M'
          : task.expected <= 5 ? 'size:L'
            : 'size:XL';

    // 根据 stdDev 推断 complexity label
    const complexityLabel = task.stdDev <= 0.3 ? 'complexity:1'
      : task.stdDev <= 0.5 ? 'complexity:2'
        : task.stdDev <= 0.8 ? 'complexity:3'
          : task.stdDev <= 1.2 ? 'complexity:4'
            : 'complexity:5';

    const labels: string[] = ['estimation', sizeLabel, complexityLabel];

    // 构建 Issue body
    const bodyParts: string[] = [];

    if (opts.includeEstimates) {
      bodyParts.push('## 📊 Effort Estimation (PERT)');
      bodyParts.push('');
      bodyParts.push('| Metric | Value |');
      bodyParts.push('|--------|-------|');
      bodyParts.push(`| Optimistic (O) | ${task.optimistic} days |`);
      bodyParts.push(`| Most Likely (M) | ${task.likely} days |`);
      bodyParts.push(`| Pessimistic (P) | ${task.pessimistic} days |`);
      bodyParts.push(`| **Expected (E)** | **${task.expected} days** |`);
      bodyParts.push(`| Std Dev (σ) | ${task.stdDev} days |`);
      bodyParts.push(`| 95% CI | [${task.confidenceInterval[0]}, ${task.confidenceInterval[1]}] days |`);

      if (task.familiarityAdjusted !== task.expected) {
        const diff = task.familiarityAdjusted > task.expected ? '+' : '';
        bodyParts.push(`| Familiarity Adjusted | ${task.familiarityAdjusted} days (${diff}${fmt(task.familiarityAdjusted - task.expected)}) |`);
      }

      bodyParts.push('');
    }

    if (taskInfo.typeLabel !== '-') {
      bodyParts.push(`**Task Type:** ${taskInfo.typeLabel}`);
      bodyParts.push('');
    }

    bodyParts.push(`*Auto-generated by Cost Estimator Reporter*`);

    issues.push({
      title: `${opts.prefix}${taskInfo.title}`,
      body: bodyParts.join('\n'),
      labels,
    });
  }

  return issues;
}

// ==================== 工厂函数 ====================

/**
 * 创建成本估算报告生成器实例
 *
 * 将 PERT 计算器的估算结果转换为人类可读的成本分析报告，支持 Markdown、JSON 和
 * GitHub Issues 三种输出格式。报告包含：执行摘要（含货币换算）、按任务类型分组统计、
 * 关键路径详情、完整任务列表、风险评估和高风险任务识别。
 *
 * 额外提供 `assessRisk` 和 `exportAsGitHubIssues` 两个独立工具函数供外部调用。
 *
 * @returns 成本估算报告生成器实例，提供 generate 和 saveToFile 方法
 * @example
 * ```ts
 * const reporter = createCostEstimatorReporter();
 *
 * // 生成 Markdown 报告
 * const markdown = reporter.generate(projectEstimate, taskEstimates, {
 *   requirementSummary: '实现用户认证模块',
 *   includeDetails: true,
 *   outputFormat: 'markdown',
 *   dailyRate: 1500,
 *   currencySymbol: '¥',
 * });
 *
 * // 保存到文件
 * await reporter.saveToFile(projectEstimate, taskEstimates, './reports/cost.md');
 *
 * // 导出为 GitHub Issues
 * const issues = exportAsGitHubIssues(taskEstimates, {
 *   prefix: '[EST] ',
 *   includeEstimates: true,
 * });
 *
 * // 独立风险评估
 * const riskAssessment = assessRisk(taskEstimates, criticalPath, 3);
 * console.log(riskAssessment.overallRiskLevel); // 'low' | 'medium' | 'high' | 'critical'
 * ```
 */
export function createCostEstimatorReporter(): CostEstimatorReporter {
  return new DefaultCostEstimatorReporter();
}
