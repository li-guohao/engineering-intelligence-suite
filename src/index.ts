import type { DebtItem } from './shared/types.js';
export type * from './shared/types.js';

import {
  TechDebtError,
  CostEstimateError,
  OnCallError,
  TechDebtErrorCode,
  CostEstimateErrorCode,
  OnCallErrorCode,
} from './shared/errors.js';

import { createComplexityAnalyzer } from './tech-debt/analyzer/complexity.js';
import { createDependencyAnalyzer } from './tech-debt/analyzer/dependencies.js';
import { createDeadCodeAnalyzer } from './tech-debt/analyzer/deadcode.js';
import type { ScoringResult } from './tech-debt/scorer.js';
import { createTechDebtScorer } from './tech-debt/scorer.js';
import { createTechDebtReporter } from './tech-debt/reporter.js';

import { createRequirementParser } from './cost-estimator/parser.js';
import type { ParsedSubTask } from './cost-estimator/parser.js';
import { createComplexityScorer } from './cost-estimator/scorer.js';
import type { TaskEstimate, ProjectEstimate, DependencyGraph as PertDependencyGraph } from './cost-estimator/calculator.js';
import { createPertCalculator } from './cost-estimator/calculator.js';
import { createCostEstimatorReporter } from './cost-estimator/reporter.js';

import { createContextCollector } from './on-call/context-collector.js';
import type { AlertInfo } from './on-call/context-collector.js';
import { createDiagnostician } from './on-call/diagnostician.js';
import type { DiagnosticResult } from './on-call/diagnostician.js';
import { createPostmortemGenerator } from './on-call/postmortem.js';
import type { ResolutionInfo } from './on-call/postmortem.js';
import { KnowledgeBase } from './on-call/knowledge-base.js';
import { logger } from './shared/logger.js';

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

// ==================== 版本信息 ====================

function resolvePackageVersion(): string {
  try {
    const currentFileUrl = import.meta.url;
    const currentDirPath = dirname(fileURLToPath(currentFileUrl));
    const packageJsonPath = join(currentDirPath, '..', 'package.json');

    const packageJsonContent = readFileSync(packageJsonPath, 'utf-8');
    const packageData = JSON.parse(packageJsonContent);

    if (typeof packageData.version === 'string' && packageData.version.length > 0) {
      return packageData.version;
    }

    logger.warn('package.json 中 version 字段为空或格式异常');
    return 'unknown';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`无法读取版本信息: ${message}`);
    return 'unknown';
  }
}

export const VERSION: string = resolvePackageVersion();

/**
 * 获取 Engineering Intelligence Suite 当前版本号
 *
 * 动态从 package.json 中读取版本字段，确保版本号与发布配置保持一致。
 *
 * @returns 版本字符串（语义化版本如 '0.2.0'），读取失败时返回 'unknown'
 * @example
 * ```ts
 * import { getVersion } from 'engineering-intelligence-suite';
 * console.log(getVersion()); // '0.2.0'
 * ```
 */
export function getVersion(): string {
  return VERSION;
}

// ==================== Tech Debt 模块接口类型 ====================

export interface AnalyzeDebtOptions {
  projectPath?: string;
  includeComplexity?: boolean;
  includeDependencies?: boolean;
  includeDeadCode?: boolean;
  topN?: number;
  outputFormat?: 'markdown' | 'json';
}

export interface TechDebtAnalysisResult {
  scoringResult: ScoringResult;
  report: string;
}

// ==================== Cost Estimator 模块接口类型 ====================

export interface EstimateCostOptions {
  requirements: string | string[];
  projectPath?: string;
  dailyRate?: number;
  currencySymbol?: string;
  outputFormat?: 'markdown' | 'json' | 'github-issues';
  techDebtInput?: DebtItem[];
}

export interface CostEstimateResult {
  projectEstimate: ProjectEstimate;
  taskEstimates: TaskEstimate[];
  report: string;
}

// ==================== On-Call 模块接口类型 ====================

export interface OnCallDiagnoseOptions {
  alertService?: string;
  alertMessage?: string;
  alertSeverity?: 'critical' | 'warning' | 'info';
  projectPath?: string;
  logKeywords?: string[];
  maxHypotheses?: number;
}

export interface PostmortemOptions {
  incidentId: string;
  service?: string;
  severity?: string;
  rootCause?: string;
  resolution?: string;
  resolver?: string;
  downtimeMinutes?: number;
  usersAffected?: number;
  projectPath?: string;
}

// ==================== 内部工具函数 ====================

function extractDebtItemsFromComplexityResults(results: Awaited<ReturnType<ReturnType<typeof createComplexityAnalyzer>['analyzeDirectory']>>): DebtItem[] {
  const items: DebtItem[] = [];
  for (const result of results) {
    for (const fn of result.functions) {
      items.push(...fn.debtItems);
    }
    items.push(...result.fileLevelDebt);
  }
  return items;
}

function extractDebtItemsFromDeadCodeResults(results: Awaited<ReturnType<ReturnType<typeof createDeadCodeAnalyzer>['analyzeDirectory']>>): DebtItem[] {
  const items: DebtItem[] = [];
  for (const result of results) {
    items.push(...result.totalDebtItems);
  }
  return items;
}

function normalizeAnalyzeDebtInput(projectPathOrOptions?: string | AnalyzeDebtOptions): AnalyzeDebtOptions {
  if (typeof projectPathOrOptions === 'string') {
    return { projectPath: projectPathOrOptions };
  }
  if (!projectPathOrOptions || typeof projectPathOrOptions !== 'object') {
    return {};
  }
  return projectPathOrOptions;
}

function normalizeEstimateCostInput(requirementsOrOptions: string | string[] | EstimateCostOptions): EstimateCostOptions {
  if (typeof requirementsOrOptions === 'string') {
    return { requirements: requirementsOrOptions };
  }
  if (Array.isArray(requirementsOrOptions)) {
    return { requirements: requirementsOrOptions };
  }
  if (!requirementsOrOptions || typeof requirementsOrOptions !== 'object') {
    throw new CostEstimateError(
      'estimateCosts: 必须提供需求文本或选项对象',
      CostEstimateErrorCode.INVALID_REQUIREMENTS
    );
  }
  if (!requirementsOrOptions.requirements) {
    throw new CostEstimateError(
      'estimateCosts: options.requirements 不能为空',
      CostEstimateErrorCode.INVALID_REQUIREMENTS
    );
  }
  return requirementsOrOptions;
}

function normalizeDiagnoseInput(incidentIdOrOptions?: string | OnCallDiagnoseOptions): OnCallDiagnoseOptions {
  if (typeof incidentIdOrOptions === 'string') {
    return { alertMessage: incidentIdOrOptions };
  }
  if (!incidentIdOrOptions || typeof incidentIdOrOptions !== 'object') {
    return {};
  }
  return incidentIdOrOptions;
}

function normalizePostmortemInput(incidentIdOrOptions: string | PostmortemOptions): PostmortemOptions {
  if (typeof incidentIdOrOptions === 'string') {
    return { incidentId: incidentIdOrOptions };
  }
  if (!incidentIdOrOptions || typeof incidentIdOrOptions !== 'object') {
    throw new OnCallError(
      'generatePostmortem: 必须提供事故 ID 或选项对象',
      OnCallErrorCode.INVALID_ALERT
    );
  }
  return incidentIdOrOptions;
}

function buildDefaultCostEstimate(raw?: import('./cost-estimator/parser.js').ParsedSubTask['estimates']): import('./shared/types.js').CostEstimate {
  const base = raw ?? { optimistic: 1, mostLikely: 2, likely: 2, pessimistic: 4, confidence: 0.5 };
  const optimistic = base.optimistic;
  const mostLikely = base.mostLikely ?? base.likely ?? base.optimistic + 1;
  const pessimistic = base.pessimistic;
  const expected = Math.round((optimistic + 4 * mostLikely + pessimistic) / 6);
  const stdDev = Math.round((pessimistic - optimistic) / 6);
  return {
    optimistic,
    pessimistic,
    likely: mostLikely,
    expected,
    stdDev,
    confidenceInterval: [Math.max(0, expected - 2 * stdDev), expected + 2 * stdDev],
  };
}

// ==================== Tech Debt: analyzeTechDebt ====================

/**
 * 分析项目技术债务（便捷方法，直接返回报告字符串）
 *
 * 串联执行复杂度分析、依赖分析、死代码分析 → 评分 → 报告生成的完整管线，
 * 返回格式化的报告文本。如需获取结构化评分数据，请使用 `analyzeTechDebtStructured`。
 *
 * @param projectPathOrOptions - 项目路径字符串或配置对象
 * @param projectPathOrOptions.projectPath - 待分析的项目根目录，默认 process.cwd()
 * @param projectPathOrOptions.includeComplexity - 是否包含复杂度分析，默认 true
 * @param projectPathOrOptions.includeDependencies - 是否包含依赖分析，默认 true
 * @param projectPathOrOptions.includeDeadCode - 是否包含死代码分析，默认 true
 * @param projectPathOrOptions.topN - Top N 债务项展示数量，默认 20
 * @param projectPathOrOptions.outputFormat - 输出格式 'markdown' | 'json'，默认 'markdown'
 * @returns 格式化后的技术债务报告字符串（Markdown 或 JSON）
 * @throws {Error} 分析过程中发生错误时抛出异常
 * @example
 * ```ts
 * import { analyzeTechDebt } from 'engineering-intelligence-suite';
 *
 * // 使用项目路径（最简调用）
 * const report = await analyzeTechDebt('./my-project');
 *
 * // 使用配置对象
 * const jsonReport = await analyzeTechDebt({
 *   projectPath: './my-project',
 *   includeDeadCode: false,
 *   outputFormat: 'json',
 * });
 * ```
 */
export async function analyzeTechDebt(projectPathOrOptions?: string | AnalyzeDebtOptions): Promise<string> {
  const result = await analyzeTechDebtStructured(projectPathOrOptions);
  return result.report;
}

/**
 * 分析项目技术债务（结构化输出）
 *
 * 串联执行复杂度分析、依赖分析、死代码分析 → 评分 → 报告生成的完整管线，
 * 返回包含评分结果和报告文本的结构化数据。与 `analyzeTechDebt` 的区别在于
 * 额外返回 `scoringResult` 对象，便于程序化处理。
 *
 * @param projectPathOrOptions - 项目路径字符串或配置对象
 * @returns 包含评分结果和格式化报告的对象
 * @returns scoringResult - 完整的评分结果（健康分、Top N 债务项、分类统计等）
 * @returns report - 格式化后的报告字符串（Markdown 或 JSON）
 * @throws {Error} 分析过程中发生错误时抛出异常
 * @example
 * ```ts
 * import { analyzeTechDebtStructured } from 'engineering-intelligence-suite';
 *
 * const result = await analyzeTechDebtStructured({
 *   projectPath: './my-project',
 *   topN: 10,
 *   outputFormat: 'markdown',
 * });
 *
 * console.log(result.scoringResult.healthScore); // 0-100 健康评分
 * console.log(result.scoringResult.topN); // Top 10 高优先级债务
 * console.log(result.report); // Markdown 报告文本
 * ```
 */
export async function analyzeTechDebtStructured(projectPathOrOptions?: string | AnalyzeDebtOptions): Promise<TechDebtAnalysisResult> {
  const opts = normalizeAnalyzeDebtInput(projectPathOrOptions);
  const projectPath = opts.projectPath ?? process.cwd();

  try {
    const allDebtItems: DebtItem[] = [];

    // 复杂度分析
    if (opts.includeComplexity !== false) {
      const complexityAnalyzer = createComplexityAnalyzer();
      const results = await complexityAnalyzer.analyzeDirectory(projectPath);
      allDebtItems.push(...extractDebtItemsFromComplexityResults(results));
    }

    // 依赖分析
    if (opts.includeDependencies !== false) {
      const dependencyAnalyzer = createDependencyAnalyzer();
      const graph = await dependencyAnalyzer.analyzeProject(projectPath);
      const debtItems = dependencyAnalyzer.convertToDebtItems(graph);
      allDebtItems.push(...debtItems);
    }

    // 死代码分析
    if (opts.includeDeadCode !== false) {
      const deadCodeAnalyzer = createDeadCodeAnalyzer();
      const results = await deadCodeAnalyzer.analyzeDirectory(projectPath);
      allDebtItems.push(...extractDebtItemsFromDeadCodeResults(results));
    }

    // 评分
    const scorer = createTechDebtScorer();
    const scoringResult = scorer.score(allDebtItems, { topN: opts.topN });

    // 报告生成
    const reporter = createTechDebtReporter();
    const report = reporter.generate(scoringResult, {
      projectPath,
      topN: opts.topN,
      outputFormat: opts.outputFormat ?? 'markdown',
    });

    return { scoringResult, report };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new TechDebtError(
      `技术债务分析失败: ${message}`,
      TechDebtErrorCode.ANALYSIS_FAILED,
      { projectPath }
    );
  }
}

// ==================== Cost Estimator: estimateCosts ====================

/**
 * 估算需求实现成本（便捷方法，直接返回报告字符串）
 *
 * 串联执行需求解析 → 复杂度评估 → PERT 三点估算 → 报告生成的完整管线，
 * 返回格式化的成本估算报告。如需获取结构化估算数据，请使用 `estimateCostsStructured`。
 *
 * @param requirementsOrOptions - 需求文本（字符串/数组）或配置对象
 * @param requirementsOrOptions.requirements - 需求描述文本，支持单条字符串或字符串数组
 * @param requirementsOrOptions.projectPath - 项目路径（用于 Git 熟悉度分析）
 * @param requirementsOrOptions.dailyRate - 人均日费率（用于货币换算）
 * @param requirementsOrOptions.currencySymbol - 货币符号，默认 '¥'
 * @param requirementsOrOptions.outputFormat - 输出格式 'markdown' | 'json' | 'github-issues'，默认 'markdown'
 * @param requirementsOrOptions.techDebtInput - 已有的技术债务项列表（作为额外复杂度因子）
 * @returns 格式化后的成本估算报告字符串
 * @throws {Error} 需求解析失败或估算过程出错时抛出异常
 * @example
 * ```ts
 * import { estimateCosts } from 'engineering-intelligence-suite';
 *
 * // 最简调用：传入需求文本
 * const report = await estimateCosts('实现用户登录和注册功能');
 *
 * // 完整配置
 * const report = await estimateCosts({
 *   requirements: ['实现用户注册', '实现用户登录', '支持第三方 OAuth'],
 *   dailyRate: 1500,
 *   currencySymbol: '¥',
 *   outputFormat: 'markdown',
 * });
 * ```
 */
export async function estimateCosts(requirementsOrOptions: string | string[] | EstimateCostOptions): Promise<string> {
  const result = await estimateCostsStructured(requirementsOrOptions);
  return result.report;
}

/**
 * 估算需求实现成本（结构化输出）
 *
 * 串联执行需求解析 → 复杂度评估 → PERT 三点估算 → 报告生成的完整管线，
 * 返回包含项目级估算、任务级估算和报告文本的结构化数据。与 `estimateCosts` 的区别
 * 在于额外返回 `projectEstimate` 和 `taskEstimates` 对象，便于程序化处理和二次开发。
 *
 * @param requirementsOrOptions - 需求文本（字符串/数组）或配置对象
 * @returns 包含完整估算数据和格式化报告的对象
 * @returns projectEstimate - 项目级汇总（总工期、置信区间、关键路径、并行度因子等）
 * @returns taskEstimates - 每个子任务的 PERT 估算明细数组
 * @returns report - 格式化后的报告字符串（Markdown 或 JSON）
 * @throws {Error} 需求解析失败或估算过程出错时抛出异常
 * @example
 * ```ts
 * import { estimateCostsStructured } from 'engineering-intelligence-suite';
 *
 * const result = await estimateCostsStructured({
 *   requirements: '实现用户认证模块，支持邮箱和手机号注册',
 *   dailyRate: 1200,
 * });
 *
 * console.log(result.projectEstimate.totalExpected); // 总期望工时（天）
 * console.log(result.projectEstimate.criticalPath); // 关键路径任务 ID 列表
 * console.log(result.taskEstimates.length); // 子任务数量
 * console.log(result.report); // 报告文本
 * ```
 */
export async function estimateCostsStructured(requirementsOrOptions: string | string[] | EstimateCostOptions): Promise<CostEstimateResult> {
  const opts = normalizeEstimateCostInput(requirementsOrOptions);

  try {
    const requirementText = Array.isArray(opts.requirements)
      ? opts.requirements.join('\n')
      : opts.requirements;

    // 1. 解析需求
    const parser = createRequirementParser();
    const parsed = parser.parse(requirementText);
    const subTasks: ParsedSubTask[] = parsed.subTasks;

    if (subTasks.length === 0) {
      throw new Error('未能从需求文本中解析出有效子任务，请检查输入内容');
    }

    // 2. 复杂度评估（模块间数据流：techDebtInput 作为额外复杂度因子）
    const scorer = createComplexityScorer();
    const assessments = subTasks.map((task) => {
      const taskForAssess: import('./shared/types.js').SubTask = {
        ...task,
        estimates: buildDefaultCostEstimate(task.estimates),
      };
      let assessment = scorer.assess(taskForAssess, { filePaths: opts.projectPath ? [opts.projectPath] : undefined });

      if (opts.techDebtInput && opts.techDebtInput.length > 0) {
        const debtBoost = Math.min(opts.techDebtInput.length * 2, 10);
        assessment = {
          ...assessment,
          technicalComplexity: Math.min(5, Math.round(assessment.technicalComplexity + debtBoost * 0.2)),
          factors: [
            ...assessment.factors,
            {
              name: '历史技术债务',
              score: Math.ceil(debtBoost / 3),
              weight: 0.15,
              details: `存在 ${opts.techDebtInput.length} 项未解决的技术债务，可能增加实现复杂度`,
            },
          ],
          rationale: `${assessment.rationale}；注意：项目存在 ${opts.techDebtInput.length} 项技术债务`,
        };
      }

      return assessment;
    });

    // 3. PERT 计算
    const calculator = createPertCalculator();
    const taskEstimates: TaskEstimate[] = subTasks.map((task, idx) => {
      const subTaskForCalc: import('./shared/types.js').SubTask = {
        ...task,
        estimates: buildDefaultCostEstimate(task.estimates),
      };
      return calculator.calculate(subTaskForCalc, assessments[idx]!);
    });

    // 构建依赖图（从 parser 的 DependencyGraph 转换为 calculator 需要的格式）
    const depGraph: PertDependencyGraph = {};
    for (const node of parsed.dependencyGraph.nodes) {
      depGraph[node.id] = node.dependencies;
    }

    const projectEstimate = calculator.calculateProject(taskEstimates, depGraph);

    // 4. 报告生成
    const reporter = createCostEstimatorReporter();
    const rawFormat = opts.outputFormat ?? 'markdown';
    const report = reporter.generate(
      projectEstimate,
      taskEstimates,
      {
        requirementSummary: requirementText.substring(0, 200),
        outputFormat: rawFormat === 'github-issues' ? 'json' : (rawFormat as 'markdown' | 'json'),
        currencySymbol: opts.currencySymbol ?? '\u00A5',
        dailyRate: opts.dailyRate ?? 0,
      },
    );

    return { projectEstimate, taskEstimates, report };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new CostEstimateError(
      `成本估算失败: ${message}`,
      CostEstimateErrorCode.CALCULATION_FAILED,
      { requirementText: Array.isArray(opts.requirements) ? opts.requirements.join(', ') : opts.requirements }
    );
  }
}

// ==================== On-Call: diagnoseIncident ====================

/**
 * 诊断生产故障（便捷入口）
 *
 * 串联执行上下文收集 → 诊断假设生成 → 报告格式化的完整 On-Call 诊断管线。
 * 自动从告警信息中提取关键词搜索错误日志，结合 Git 历史和部署记录生成
 * 根因假设列表，最终输出格式化的诊断报告。
 *
 * @param incidentIdOrOptions - 事故描述文本或配置对象
 * @param incidentIdOrOptions.alertService - 告警服务名称，默认 'unknown-service'
 * @param incidentIdOrOptions.alertMessage - 告警消息内容，默认 '检测到异常告警'
 * @param incidentIdOrOptions.alertSeverity - 告警级别 'critical' | 'warning' | 'info'，默认 'critical'
 * @param incidentIdOrOptions.projectPath - 项目路径（用于 Git 日志和日志文件搜索）
 * @param incidentIdOrOptions.logKeywords - 额外的日志搜索关键词
 * @param incidentIdOrOptions.maxHypotheses - 最大生成假设数量，默认 5
 * @returns 格式化后的诊断报告字符串（Markdown 格式）
 * @throws {Error} 上下文收集或诊断过程出错时抛出异常
 * @example
 * ```ts
 * import { diagnoseIncident } from 'engineering-intelligence-suite';
 *
 * // 最简调用：传入告警描述
 * const report = await diagnoseIncident('支付服务超时，P99 > 5s');
 *
 * // 完整配置
 * const report = await diagnoseIncident({
 *   alertService: 'payment-api',
 *   alertMessage: 'Payment timeout during peak hours',
 *   alertSeverity: 'critical',
 *   projectPath: './services/payment',
 *   maxHypotheses: 8,
 * });
 * ```
 */
export async function diagnoseIncident(incidentIdOrOptions?: string | OnCallDiagnoseOptions): Promise<string> {
  const opts = normalizeDiagnoseInput(incidentIdOrOptions);

  try {
    const alertInfo: AlertInfo = {
      service: opts.alertService ?? 'unknown-service',
      severity: opts.alertSeverity ?? 'critical',
      message: opts.alertMessage ?? '检测到异常告警',
    };

    const collector = createContextCollector();
    const context = await collector.collect(alertInfo, {
      projectPath: opts.projectPath,
      logSearchPaths: opts.logKeywords ? [`./logs`] : undefined,
    });

    const diagnostician = createDiagnostician();
    const result = diagnostician.generateHypotheses(context, {
      maxHypotheses: opts.maxHypotheses ?? 5,
    });

    return formatDiagnosticReport(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new OnCallError(
      `故障诊断失败: ${message}`,
      OnCallErrorCode.DIAGNOSIS_FAILED,
      false,
      { alertService: opts.alertService, alertMessage: opts.alertMessage }
    );
  }
}

function formatDiagnosticReport(result: DiagnosticResult): string {
  const lines: string[] = [];

  lines.push('# \u{1F50D} Incident Diagnostic Report');
  lines.push('');
  lines.push(`**Incident ID:** ${result.incidentId}`);
  lines.push(`**Generated At:** ${result.generatedAt}`);
  lines.push(`**Confidence Level:** ${result.meta.confidenceLevel.toUpperCase()}`);
  lines.push(`**Total Hypotheses:** ${result.meta.totalHypotheses}`);
  lines.push('');
  lines.push('## Context Summary');
  lines.push('');
  lines.push(result.contextSummary);
  lines.push('');

  if (result.hypotheses.length > 0) {
    lines.push('## Diagnostic Hypotheses');
    lines.push('');
    for (let i = 0; i < result.hypotheses.length; i += 1) {
      const h = result.hypotheses[i]!;
      lines.push(`### Hypothesis ${i + 1}: ${h.hypothesis}`);
      lines.push('');
      lines.push(`- **Likelihood:** ${h.likelihood}%`);
      lines.push(`- **Category:** ${h.category}`);
      lines.push(`- **Estimated Investigation Time:** ${h.estimatedInvestigationTime}`);
      lines.push('');
      lines.push('**Verification Steps:**');
      for (const step of h.verificationSteps) {
        const cmdSuffix = step.command ? ` \u2014 \`${step.command}\`` : '';
        lines.push(`${step.step}. ${step.action} (\u9884\u671F: ${step.expectedOutcome})${cmdSuffix}`);
      }
      lines.push('');
    }
  } else {
    lines.push('> 未生成有效的诊断假设，建议收集更多上下文信息后重试。');
    lines.push('');
  }

  lines.push('## Suggested First Action');
  lines.push('');
  lines.push(result.meta.suggestedFirstAction);
  lines.push('');
  lines.push('---');
  lines.push('*Report generated by Engineering Intelligence Suite - On-Call Assistant*');

  return lines.join('\n');
}

// ==================== On-Call: generatePostmortem ====================

/**
 * 生成事故复盘报告（Postmortem）
 *
 * 串联执行上下文收集 → 诊断（可选，当未提供 rootCause 时自动触发）→
 * Postmortem 报告生成的完整管线。输出包含时间线、根因分析、影响评估、
 * 改进措施和经验教训的结构化复盘报告。
 *
 * @param incidentIdOrOptions - 事故 ID 字符串或配置对象（必须提供）
 * @param incidentIdOrOptions.incidentId - 事故唯一标识
 * @param incidentIdOrOptions.service - 故障服务名称
 * @param incidentIdOrOptions.severity - 事故严重度（SEV-1 ~ SEV-5 或文本别名）
 * @param incidentIdOrOptions.rootCause - 确认的根因描述（若不提供将自动诊断推断）
 * @param incidentIdOrOptions.resolution - 解决方案描述
 * @param incidentIdOrOptions.resolver - 处理人姓名
 * @param incidentIdOrOptions.downtimeMinutes - 停机时长（分钟）
 * @param incidentIdOrOptions.usersAffected - 受影响用户数
 * @param incidentIdOrOptions.projectPath - 项目路径
 * @returns 格式化后的 Postmortem 报告字符串（Markdown 格式）
 * @throws {Error} 必须提供 incidentId 或有效的选项对象；其他环节出错时抛出异常
 * @example
 * ```ts
 * import { generatePostmortem } from 'engineering-intelligence-suite';
 *
 * // 最简调用：仅传入事故 ID（根因将自动诊断）
 * const report = await generatePostmortem('INC-20250115-001');
 *
 * // 完整配置
 * const report = await generatePostmortem({
 *   incidentId: 'INC-20250115-001',
 *   service: 'payment-api',
 *   severity: 'SEV-1',
 *   rootCause: '数据库连接池耗尽',
 *   resolution: '增大连接池上限并添加熔断器',
 *   resolver: 'alice',
 *   downtimeMinutes: 45,
 *   usersAffected: 10000,
 * });
 * ```
 */
export async function generatePostmortem(incidentIdOrOptions: string | PostmortemOptions): Promise<string> {
  const opts = normalizePostmortemInput(incidentIdOrOptions);

  try {
    const alertInfo: AlertInfo = {
      service: opts.service ?? 'unknown-service',
      severity: 'critical',
      message: `\u4E8B\u6545: ${opts.incidentId}`,
      timestamp: new Date().toISOString(),
    };

    const collector = createContextCollector();
    const context = await collector.collect(alertInfo, {
      projectPath: opts.projectPath,
    });

    let diagnosticResult: DiagnosticResult | undefined;

    if (!opts.rootCause) {
      const diagnostician = createDiagnostician();
      diagnosticResult = diagnostician.generateHypotheses(context);
      if (diagnosticResult.hypotheses.length > 0) {
        opts.rootCause = diagnosticResult.hypotheses[0]?.hypothesis ?? '\u5F85\u8FDB\u4E00\u6B65\u5206\u6790';
      } else {
        opts.rootCause = '\u5F85\u8FDB\u4E00\u6B65\u5206\u6790';
      }
    }

    const resolution: ResolutionInfo = {
      resolvedAt: new Date().toISOString(),
      rootCause: opts.rootCause ?? '\u5F85\u8FDB\u4E00\u6B65\u5206\u6790',
      resolution: opts.resolution ?? '\u89E3\u51B3\u65B9\u6848\u5F85\u586B\u5199',
      resolver: opts.resolver ?? 'on-call-engineer',
      downtimeMinutes: opts.downtimeMinutes ?? 0,
      usersAffected: opts.usersAffected,
      severity: mapSeverityToSEV(opts.severity),
    };

    const generator = createPostmortemGenerator();
    const report = generator.generate(context, resolution, {
      diagnosticResult,
      outputFormat: 'markdown',
    });

    return generator.renderMarkdown(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new OnCallError(
      `\u4E8B\u6545\u590D\u76D8\u62A5\u544A\u751F\u6210\u5931\u8D25: ${message}`,
      OnCallErrorCode.CONTEXT_COLLECTION_FAILED,
      false,
      { incidentId: opts.incidentId }
    );
  }
}

function mapSeverityToSEV(severity?: string): ResolutionInfo['severity'] {
  const sevMap: Record<string, ResolutionInfo['severity']> = {
    'SEV-1': 'SEV-1', 'SEV-2': 'SEV-2', 'SEV-3': 'SEV-3', 'SEV-4': 'SEV-4', 'SEV-5': 'SEV-5',
    critical: 'SEV-1', major: 'SEV-2', minor: 'SEV-3', low: 'SEV-4', info: 'SEV-5',
  };
  return sevMap[severity ?? ''] ?? 'SEV-3';
}

// ==================== 知识库导出 ====================

export { KnowledgeBase };
