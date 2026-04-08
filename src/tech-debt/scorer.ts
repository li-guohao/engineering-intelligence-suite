import type { DebtItem, ComplexityMetrics } from '../shared/types.js';

// ==================== 类型定义 ====================

export type DebtType = 'complexity' | 'dependency' | 'deadcode';

export type DebtSeverity = DebtItem['severity'];

export interface ScoredDebtItem extends DebtItem {
  debtType: DebtType;
  impactScore: number;
  fixCost: number;
  roi: number;
  priority: number;
}

export interface CategoryStats {
  category: DebtType;
  count: number;
  totalImpact: number;
  totalCost: number;
  avgROI: number;
  severityBreakdown: Record<DebtSeverity, number>;
}

export interface ScoringResult {
  healthScore: number;
  scoredItems: ScoredDebtItem[];
  topN: ScoredDebtItem[];
  categoryStats: CategoryStats[];
  summary: {
    totalDebts: number;
    totalImpact: number;
    estimatedFixTime: number;
    highestROIItem: ScoredDebtItem | null;
  };
}

export interface ScorerOptions {
  topN?: number;
  gitHistoryDays?: number;
  coreModuleThreshold?: number;
  customWeights?: {
    freq?: Record<string, number>;
    failureCorrelation?: Record<DebtType, number>;
  };
}

export interface TechDebtScorer {
  score(debtItems: DebtItem[], options?: ScorerOptions): ScoringResult;
}

// ==================== 默认配置 ====================

const DEFAULT_OPTIONS: Required<ScorerOptions> = {
  topN: 20,
  gitHistoryDays: 90,
  coreModuleThreshold: 5,
  customWeights: {},
};

const DEFAULT_FREQ_WEIGHTS: Record<string, number> = {
  recent_30d: 2.0,
  recent_90d: 1.5,
  older: 1.0,
};

const DEFAULT_FAILURE_CORRELATION: Record<DebtType, number> = {
  dependency: 2.0,
  deadcode: 2.0,
  complexity: 1.5,
};

// ==================== 债务来源推断 ====================
// 通过 DebtItem.id 前缀推断债务来源于哪个分析器

function inferDebtType(item: DebtItem): DebtType {
  const id = item.id.toLowerCase();
  if (id.startsWith('complexity-')) return 'complexity';
  if (id.startsWith('circular-dep-') || id.startsWith('high-coupling-')) return 'dependency';
  if (id.startsWith('deadcode-')) return 'deadcode';
  // 兜底：根据 description 关键词推断
  const desc = item.description.toLowerCase();
  if (desc.includes('循环依赖') || desc.includes('耦合') || desc.includes('高耦合')) return 'dependency';
  if (desc.includes('不可达') || desc.includes('未使用') || desc.includes('注释掉') || desc.includes('死代码')) return 'deadcode';
  if (desc.includes('圈复杂度') || desc.includes('行数过多') || desc.includes('参数数量') || desc.includes('嵌套层级')) return 'complexity';
  // 最终兜底归入 complexity（最常见类型）
  return 'complexity';
}

// ==================== 影响分计算 ====================
// Impact = files_affected × freq_weight × failure_correlation_weight

interface ImpactInput {
  item: DebtItem;
  debtType: DebtType;
  fileDependencyCount: number;
  isCircularDep: boolean;
  lastModifiedDaysAgo: number;
  failureCorrelationMap: Record<DebtType, number>;
  freqWeightMap: Record<string, number>;
}

function calculateImpact(input: ImpactInput): number {
  const { item, debtType, fileDependencyCount: _fileDependencyCount, isCircularDep, lastModifiedDaysAgo, failureCorrelationMap, freqWeightMap } = input;

  // files_affected: 循环依赖影响多个文件计为 2，单文件问题计为 1
  const filesAffected = isCircularDep ? 2 : 1;

  // freq_weight: 根据修改频率确定权重
  let freqWeight = freqWeightMap.older ?? DEFAULT_FREQ_WEIGHTS.older;
  if (lastModifiedDaysAgo <= 30) {
    freqWeight = freqWeightMap.recent_30d ?? DEFAULT_FREQ_WEIGHTS.recent_30d;
  } else if (lastModifiedDaysAgo <= 90) {
    freqWeight = freqWeightMap.recent_90d ?? DEFAULT_FREQ_WEIGHTS.recent_90d;
  }

  // failure_correlation_weight: 根据债务类型确定故障关联权重
  // 死代码中的不可达分支也属于高风险
  const isUnreachableBranch = debtType === 'deadcode' &&
    (item.description.includes('不可达') || item.description.includes('infinite-loop'));
  let failureWeight = failureCorrelationMap[debtType] ?? DEFAULT_FAILURE_CORRELATION[debtType] ?? 1.0;
  if (isUnreachableBranch) {
    failureWeight = Math.max(failureWeight, 2.0);
  }

  return filesAffected * (freqWeight ?? 1) * failureWeight;
}

// ==================== 修复成本估算 ====================
// Cost = base_cost × complexity_multiplier × risk_multiplier

interface CostInput {
  metrics: ComplexityMetrics;
  isCoreModule: boolean;
  hasCircularDep: boolean;
}

function calculateFixCost(input: CostInput): number {
  const { metrics, isCoreModule, hasCircularDep } = input;
  const loc = Math.max(0, metrics.linesOfCode);
  const cyclomatic = Math.max(0, metrics.cyclomatic);

  // base_cost: 基于代码行数的工时估算（天）
  let baseCost: number;
  if (loc < 20) baseCost = 0.5;
  else if (loc <= 50) baseCost = 1;
  else if (loc <= 100) baseCost = 2;
  else if (loc <= 500) baseCost = 5;
  else baseCost = 10;

  // complexity_multiplier: 圈复杂度乘数
  let complexityMultiplier = 1.0;
  if (cyclomatic > 25) complexityMultiplier = 2.0;
  else if (cyclomatic > 15) complexityMultiplier = 1.5;

  // risk_multiplier: 风险乘数
  let riskMultiplier = 1.0;
  if (isCoreModule) riskMultiplier = 1.5;
  if (hasCircularDep) riskMultiplier = Math.max(riskMultiplier, 1.3);

  return baseCost * complexityMultiplier * riskMultiplier;
}

// ==================== ROI 计算 ====================
// ROI = Impact / Cost（带除零保护）

function calculateROI(impact: number, cost: number): number {
  if (cost <= 0) return impact > 0 ? Infinity : 0;
  return impact / cost;
}

// ==================== 排序 ====================
// 规则：ROI 降序 → Impact 降序 → Cost 升序

function sortByPriority(items: ScoredDebtItem[]): ScoredDebtItem[] {
  return [...items].sort((a, b) => {
    // ROI 降序（Infinity 排最后面，避免干扰正常排序）
    const aRoi = Number.isFinite(a.roi) ? a.roi : -1;
    const bRoi = Number.isFinite(b.roi) ? b.roi : -1;
    if (Math.abs(bRoi - aRoi) > 0.0001) return bRoi - aRoi;

    // Impact 降序
    if (Math.abs(b.impactScore - a.impactScore) > 0.0001) return b.impactScore - a.impactScore;

    // Cost 升序
    return a.fixCost - b.fixCost;
  });
}

// ==================== 健康评分 ====================
// healthScore = 100 - Σ(penalty)，clamp 到 [0, 100]

/**
 * 各严重度等级对健康评分的惩罚值（负数表示扣分）
 *
 * 设计依据：
 * - critical (-5)：严重缺陷可能导致服务中断或数据丢失，扣分最重
 * - high (-3)：高风险问题影响核心功能，需优先处理
 * - medium (-1)：中等风险问题，可在迭代中逐步修复
 * - low (-0.5)：低风险问题，可延后处理但仍计入技术债务
 *
 * 惩罚值采用非线性递减设计，确保高严重度问题在健康评分中占据主导权重。
 * 健康评分公式：healthScore = max(0, min(100, 100 + Σ(penalty)))
 */
const SEVERITY_PENALTY: Record<DebtSeverity, number> = {
  critical: -5,
  high: -3,
  medium: -1,
  low: -0.5,
};

function calculateHealthScore(items: ScoredDebtItem[]): number {
  let penaltyTotal = 0;
  for (const item of items) {
    penaltyTotal += SEVERITY_PENALTY[item.severity] ?? 0;
  }
  return Math.max(0, Math.min(100, 100 - penaltyTotal));
}

// ==================== 分类统计 ====================

function buildCategoryStats(items: ScoredDebtItem[]): CategoryStats[] {
  const map = new Map<DebtType, {
    count: number;
    totalImpact: number;
    totalCost: number;
    roiSum: number;
    severityBreakdown: Record<DebtSeverity, number>;
  }>();

  for (const item of items) {
    const existing = map.get(item.debtType);
    if (!existing) {
      map.set(item.debtType, {
        count: 1,
        totalImpact: item.impactScore,
        totalCost: item.fixCost,
        roiSum: Number.isFinite(item.roi) ? item.roi : 0,
        severityBreakdown: { critical: 0, high: 0, medium: 0, low: 0 },
      });
      map.get(item.debtType)!.severityBreakdown[item.severity] += 1;
    } else {
      existing.count += 1;
      existing.totalImpact += item.impactScore;
      existing.totalCost += item.fixCost;
      existing.roiSum += Number.isFinite(item.roi) ? item.roi : 0;
      existing.severityBreakdown[item.severity] += 1;
    }
  }

  const stats: CategoryStats[] = [];
  const entries = Array.from(map.entries());
  for (let i = 0; i < entries.length; i += 1) {
    const [category, data] = entries[i]!;
    stats.push({
      category,
      count: data.count,
      totalImpact: data.totalImpact,
      totalCost: data.totalCost,
      avgROI: data.count > 0 ? data.roiSum / data.count : 0,
      severityBreakdown: data.severityBreakdown,
    });
  }

  return stats.sort((a, b) => b.totalImpact - a.totalImpact);
}

// ==================== 辅助：从描述中提取元信息 ====================

function extractIsCircularDep(item: DebtItem): boolean {
  return item.id.toLowerCase().startsWith('circular-dep-') ||
    item.description.includes('循环依赖');
}

function extractLastModifiedDaysAgo(_item: DebtItem, gitHistoryDays: number): number {
  // 无 Git 信息时默认返回超过 gitHistoryDays 天，即使用最低频率权重
  // 集成 Git 历史后可替换为实际数据
  return gitHistoryDays + 1;
}

// ==================== 主评分引擎 ====================

class DefaultTechDebtScorer implements TechDebtScorer {
  score(debtItems: DebtItem[], options?: ScorerOptions): ScoringResult {
    // 参数防御
    const safeItems = Array.isArray(debtItems) ? debtItems : [];
    const opts = { ...DEFAULT_OPTIONS, ...options };

    // 合并自定义权重
    const freqWeights = { ...DEFAULT_FREQ_WEIGHTS, ...(opts.customWeights.freq ?? {}) };
    const failureCorrelations = { ...DEFAULT_FAILURE_CORRELATION, ...(opts.customWeights.failureCorrelation ?? {}) };

    // 预处理：统计每个文件被多少个债务项涉及（用于判断核心模块）
    const fileDebtCount = new Map<string, number>();
    for (const item of safeItems) {
      const current = fileDebtCount.get(item.file) ?? 0;
      fileDebtCount.set(item.file, current + 1);
    }

    // 对每个债务项进行量化评分
    const scoredItems: ScoredDebtItem[] = safeItems.map((item) => {
      const debtType = inferDebtType(item);
      const isCircularDep = extractIsCircularDep(item);
      const lastModifiedDaysAgo = extractLastModifiedDaysAgo(item, opts.gitHistoryDays);

      // 判断是否为核心模块（被超过 threshold 个其他文件涉及则视为核心模块）
      // 此处简化处理：若该文件自身有较多债务项，说明它是热点模块
      const isCoreModule = (fileDebtCount.get(item.file) ?? 0) >= opts.coreModuleThreshold;

      const impact = calculateImpact({
        item,
        debtType,
        fileDependencyCount: fileDebtCount.get(item.file) ?? 0,
        isCircularDep,
        lastModifiedDaysAgo,
        failureCorrelationMap: failureCorrelations,
        freqWeightMap: freqWeights,
      });

      const cost = calculateFixCost({
        metrics: item.metrics,
        isCoreModule,
        hasCircularDep: isCircularDep,
      });

      const roi = calculateROI(impact, cost);

      return {
        ...item,
        debtType,
        impactScore: impact,
        fixCost: cost,
        roi,
        priority: 0,
      };
    });

    // 排序并分配优先级
    const sorted = sortByPriority(scoredItems);
    sorted.forEach((item, index) => {
      item.priority = index + 1;
    });

    // 提取 Top N
    const topN = sorted.slice(0, opts.topN);

    // 汇总信息
    const totalImpact = sorted.reduce((sum, item) => sum + item.impactScore, 0);
    const estimatedFixTime = sorted.reduce((sum, item) => sum + item.fixCost, 0);
    const highestROIItem = sorted.length > 0 ? sorted[0]! : null;

    return {
      healthScore: calculateHealthScore(sorted),
      scoredItems: sorted,
      topN,
      categoryStats: buildCategoryStats(sorted),
      summary: {
        totalDebts: sorted.length,
        totalImpact,
        estimatedFixTime,
        highestROIItem,
      },
    };
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建技术债务评分器实例
 *
 * 对各分析器产出的 DebtItem 进行量化评分，计算每项债务的影响分（Impact）、
 * 修复成本（Fix Cost）和投资回报率（ROI），最终按优先级排序并输出健康评分。
 * 评分结果供 Reporter 生成可读报告。
 *
 * 核心算法：
 * - Impact = 文件影响数 × 频率权重 × 故障关联权重
 * - Fix Cost = 基础工时 × 复杂度乘数 × 风险乘数
 * - ROI = Impact / Cost（带除零保护）
 * - Health Score = 100 - Σ(严重度惩罚分)，clamp 到 [0, 100]
 *
 * @returns 技术债务评分器实例，提供 score 方法
 * @example
 * ```ts
 * const scorer = createTechDebtScorer();
 *
 * const result = scorer.score(debtItems, {
 *   topN: 20,
 *   gitHistoryDays: 90,
 *   customWeights: {
 *     freq: { recent_30d: 3.0 },
 *     failureCorrelation: { dependency: 2.5 },
 *   },
 * });
 *
 * console.log(result.healthScore); // 0-100 的健康评分
 * console.log(result.topN); // Top N 高优先级债务项
 * console.log(result.categoryStats); // 按类别统计
 * ```
 */
export function createTechDebtScorer(): TechDebtScorer {
  return new DefaultTechDebtScorer();
}
