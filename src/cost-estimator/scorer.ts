import { execSync } from 'child_process';
import type { SubTask } from '../shared/types.js';

// ==================== 类型导出（供 calculator.ts 使用） ====================

export type SubTaskType = 'setup' | 'schema-change' | 'api-endpoint' | 'business-logic' | 'ui-component' | 'integration' | 'testing' | 'documentation' | 'deployment';

// ==================== 核心接口定义 ====================

export interface ComplexityFactor {
  name: string;
  score: number;
  weight: number;
  details: string;
}

export interface ComplexityAssessment {
  technicalComplexity: number;
  uncertainty: number;
  familiarityAdjustment: number;
  factors: ComplexityFactor[];
  rationale: string;
}

export interface AssessmentContext {
  filePaths?: string[];
  gitHistoryDays?: number;
  customMetadata?: Record<string, unknown>;
}

export interface ScorerOptions {
  customWeights?: Record<string, number>;
  gitHistoryDays?: number;
  familiarityEnabled?: boolean;
}

export interface ComplexityScorer {
  assess(subTask: SubTask, context?: AssessmentContext): ComplexityAssessment;
}

// ==================== 评估维度定义 ====================
// 每个维度 1-5 分，权重用于加权平均计算总分

interface DimensionConfig {
  name: string;
  label: string;
  description: string;
  defaultWeight: number;
}

const TECHNICAL_DIMENSIONS: DimensionConfig[] = [
  { name: 'codebase-complexity', label: '代码库复杂度', description: '目标模块现有代码的质量和复杂程度', defaultWeight: 0.25 },
  { name: 'architecture-impact', label: '架构影响范围', description: '改动会影响多少模块/层', defaultWeight: 0.20 },
  { name: 'new-technology', label: '新技术引入', description: '是否需要使用团队不熟悉的技术', defaultWeight: 0.20 },
  { name: 'data-migration', label: '数据迁移复杂度', description: '是否涉及数据结构变更或数据迁移', defaultWeight: 0.15 },
  { name: 'integration-points', label: '集成点数量', description: '需要与多少外部系统/服务交互', defaultWeight: 0.20 },
];

const UNCERTAINTY_DIMENSIONS: DimensionConfig[] = [
  { name: 'requirement-clarity', label: '需求清晰度', description: '需求文档的详细程度和明确性', defaultWeight: 0.30 },
  { name: 'external-dependencies', label: '外部依赖风险', description: '对外部 API 或服务的依赖稳定性', defaultWeight: 0.25 },
  { name: 'team-experience', label: '团队经验', description: '团队对相关技术栈的熟悉程度', defaultWeight: 0.25 },
  { name: 'scope-creep-risk', label: '范围蔓延风险', description: '需求边界是否清晰，是否存在扩展可能', defaultWeight: 0.20 },
];

// ==================== 默认配置 ====================

const DEFAULT_OPTIONS: Required<ScorerOptions> = {
  customWeights: {},
  gitHistoryDays: 90,
  familiarityEnabled: true,
};

// ==================== 维度评分推断逻辑 ====================
// 从 SubTask 的 complexity 和 uncertainty 字段推断各维度分数
// 这是一个启发式映射，实际应用中可替换为 AI 评估或专家打分

function inferTechnicalScore(dimensionName: string, subTask: SubTask): number {
  const complexityMap: Record<string, Record<string, number>> = {
    'codebase-complexity': { trivial: 1, simple: 2, moderate: 3, complex: 4, 'very-complex': 5 },
    'architecture-impact': { trivial: 1, simple: 2, moderate: 3, complex: 4, 'very-complex': 5 },
    'new-technology':        { trivial: 1, simple: 2, moderate: 3, complex: 4, 'very-complex': 5 },
    'data-migration':       { trivial: 1, simple: 1, moderate: 2, complex: 3, 'very-complex': 5 },
    'integration-points':   { trivial: 1, simple: 2, moderate: 3, complex: 4, 'very-complex': 5 },
  };

  const dimensionScores = complexityMap[dimensionName];
  if (!dimensionScores) return 3;

  const rawScore = dimensionScores[subTask.complexity] ?? 3;

  // 根据任务描述中的关键词微调分数
  const desc = subTask.description.toLowerCase();
  let adjustedScore = rawScore;

  if (desc.includes('重构') || desc.includes('refactor')) adjustedScore = Math.max(adjustedScore, 3);
  if (desc.includes('遗留') || desc.includes('legacy')) adjustedScore = Math.min(5, adjustedScore + 1);
  if (desc.includes('全新') || desc.includes('from scratch')) adjustedScore = Math.min(5, adjustedScore + 1);
  if (desc.includes('简单') || desc.includes('simple')) adjustedScore = Math.max(1, adjustedScore - 1);
  if (desc.includes('微调') || desc.includes('minor')) adjustedScore = Math.max(1, adjustedScore - 1);

  return Math.max(1, Math.min(5, adjustedScore));
}

function inferUncertaintyScore(dimensionName: string, subTask: SubTask): number {
  const uncertaintyMap: Record<string, Record<string, number>> = {
    'requirement-clarity':     { low: 1, medium: 2, high: 4, 'very-high': 5 },
    'external-dependencies':   { low: 1, medium: 2, high: 3, 'very-high': 5 },
    'team-experience':         { low: 2, medium: 3, high: 4, 'very-high': 5 },
    'scope-creep-risk':       { low: 1, medium: 2, high: 4, 'very-high': 5 },
  };

  const dimensionScores = uncertaintyMap[dimensionName];
  if (!dimensionScores) return 3;

  const rawScore = dimensionScores[subTask.uncertainty] ?? 3;

  // 根据描述关键词微调
  const desc = subTask.description.toLowerCase();
  let adjustedScore = rawScore;

  if (desc.includes('POC') || desc.includes('prototype') || desc.includes('探索')) {
    adjustedScore = Math.min(5, adjustedScore + 1);
  }
  if (desc.includes('明确') || desc.includes('clear') || desc.includes('规格')) {
    adjustedScore = Math.max(1, adjustedScore - 1);
  }
  if (desc.includes('待定') || desc.includes('TBD') || desc.includes('可能变化')) {
    adjustedScore = Math.min(5, adjustedScore + 1);
  }

  return Math.max(1, Math.min(5, adjustedScore));
}

// ==================== 加权平均计算 ====================
// 总分 = Σ(score_i × weight_i) / Σ(weight_i)，结果四舍五入到 1 位小数

function calculateWeightedAverage(factors: ComplexityFactor[]): number {
  if (factors.length === 0) return 3.0;

  let totalWeightedScore = 0;
  let totalWeight = 0;

  for (let i = 0; i < factors.length; i += 1) {
    const factor = factors[i]!;
    totalWeightedScore += factor.score * factor.weight;
    totalWeight += factor.weight;
  }

  if (totalWeight <= 0) return 3.0;

  const average = totalWeightedScore / totalWeight;
  return Math.round(average * 10) / 10;
}

// ==================== 熟悉度调整因子计算 ====================
// 基于 Git 历史推断团队对目标代码的熟悉程度
// 返回值范围：[0.5, 1.5]
// 0.5 = 非常熟悉（可加速 50%）
// 1.0 = 正常速度
// 1.5 = 完全不熟悉（需额外 50% 时间）

function fetchGitHistory(filePaths: string[], days: number): {
  commitCount: number;
  authorCount: number;
  lastCommitDaysAgo: number;
} {
  try {
    if (filePaths.length === 0) {
      return { commitCount: 0, authorCount: 0, lastCommitDaysAgo: days + 1 };
    }

    const sinceDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
    const fileArgs = filePaths.map((f) => `"${f}"`).join(' ');

    // 统计近期提交次数
    const logCmd = `git log --since="${sinceDate}" --pretty=format:"%H|%aN" -- ${fileArgs}`;
    const logOutput = execSync(logCmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

    const lines = logOutput.split('\n').filter((line) => line.length > 0);
    const authors = new Set<string>();

    for (let i = 0; i < lines.length; i += 1) {
      const parts = lines[i]!.split('|');
      if (parts[1]) authors.add(parts[1]!);
    }

    // 获取最后一次提交时间
    let lastCommitDaysAgo = days + 1;
    try {
      const lastDateCmd = `git log -1 --format="%ai" -- ${fileArgs}`;
      const lastDateOutput = execSync(lastDateCmd, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();

      if (lastDateOutput) {
        const lastDate = new Date(lastDateOutput);
        const now = new Date();
        lastCommitDaysAgo = Math.floor((now.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24));
      }
    } catch {
      // 无提交记录，保持默认值
    }

    return {
      commitCount: lines.length,
      authorCount: authors.size,
      lastCommitDaysAgo: Math.max(0, lastCommitDaysAgo),
    };
  } catch {
    // Git 命令执行失败（如非 Git 仓库），返回无历史记录的默认值
    return { commitCount: 0, authorCount: 0, lastCommitDaysAgo: days + 1 };
  }
}

function calculateFamiliarityAdjustment(
  commitCount: number,
  authorCount: number,
  lastCommitDaysAgo: number,
  analysisWindowDays: number,
): number {
  // 核心逻辑：
  // 1. 近期修改频繁 → 团队熟悉 → adjustment 接近 0.8-1.0（加速）
  // 2. 从未修改或很久前修改 → 不熟悉 → adjustment 接近 1.2-1.5（减速）
  //
  // 公式设计：
  // - commitFrequency: 归一化的提交频率 [0, 1]
  // - recencyFactor: 时间衰减因子 [0, 1]
  // - diversityFactor: 作者多样性加成 [0.9, 1.1]
  //
  // 最终 adjustment = 1.5 - (commitFrequency × 0.5 + recencyFactor × 0.3) × diversityFactor

  const maxExpectedCommits = 50;
  const commitFrequency = Math.min(1, commitCount / maxExpectedCommits);

  // 越近期修改，recency 越高；超过窗口期则为 0
  const recencyFactor = lastCommitDaysAgo <= analysisWindowDays
    ? 1 - (lastCommitDaysAgo / analysisWindowDays)
    : 0;

  // 多人参与过修改说明团队整体较熟悉
  const diversityFactor = authorCount >= 3 ? 0.9 : authorCount >= 2 ? 0.95 : 1.0;

  // 基础公式：从 1.5（完全不熟悉）向 0.5（非常熟悉）映射
  const rawAdjustment = 1.5 - (commitFrequency * 0.6 + recencyFactor * 0.4) * diversityFactor;

  // clamp 到 [0.5, 1.5]
  return Math.max(0.5, Math.min(1.5, Math.round(rawAdjustment * 100) / 100));
}

// ==================== 评分理由生成 ====================

function generateRationale(assessment: ComplexityAssessment): string {
  const parts: string[] = [];

  const techLevel = ['极低', '较低', '中等', '较高', '极高'][assessment.technicalComplexity - 1] ?? '未知';
  const uncertLevel = ['很低', '较低', '中等', '较高', '极高'][assessment.uncertainty - 1] ?? '未知';

  parts.push(`技术复杂度：${techLevel}（${assessment.technicalComplexity}/5）`);
  parts.push(`不确定度：${uncertLevel}（${assessment.uncertainty}/5）`);

  if (assessment.familiarityAdjustment < 0.9) {
    parts.push(`团队熟悉度高，预计可加速 ${Math.round((1 - assessment.familiarityAdjustment) * 100)}%`);
  } else if (assessment.familiarityAdjustment > 1.1) {
    parts.push(`团队熟悉度低，预计需额外 ${Math.round((assessment.familiarityAdjustment - 1) * 100)}% 时间`);
  }

  // 提取得分最高的 2 个因素作为关键驱动因素
  const topFactors = [...assessment.factors]
    .sort((a, b) => (b.score * b.weight) - (a.score * a.weight))
    .slice(0, 2);

  if (topFactors.length > 0) {
    const factorNames = topFactors.map((f) => f.name).join('、');
    parts.push(`主要影响因素：${factorNames}`);
  }

  return parts.join('；');
}

// ==================== 主评估引擎 ====================

class DefaultComplexityScorer implements ComplexityScorer {
  private options: Required<ScorerOptions>;

  constructor(options?: ScorerOptions) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  assess(subTask: SubTask, context?: AssessmentContext): ComplexityAssessment {
    // 参数防御性校验
    if (!subTask || typeof subTask !== 'object') {
      throw new Error('assess(): subTask 必须为有效的 SubTask 对象');
    }
    if (!subTask.id || !subTask.description) {
      throw new Error('assess(): subTask 缺少必要字段 id 或 description');
    }

    const ctx = context ?? {};
    const analysisDays = ctx.gitHistoryDays ?? this.options.gitHistoryDays;

    // ---- 1. 技术复杂度评估 ----
    const technicalFactors: ComplexityFactor[] = TECHNICAL_DIMENSIONS.map((dim) => {
      const customWeight = this.options.customWeights[`technical.${dim.name}`];
      const score = inferTechnicalScore(dim.name, subTask);
      return {
        name: dim.label,
        score,
        weight: customWeight ?? dim.defaultWeight,
        details: this.generateTechnicalDetail(score),
      };
    });

    const technicalComplexity = calculateWeightedAverage(technicalFactors);

    // ---- 2. 不确定度评估 ----
    const uncertaintyFactors: ComplexityFactor[] = UNCERTAINTY_DIMENSIONS.map((dim) => {
      const customWeight = this.options.customWeights[`uncertainty.${dim.name}`];
      const score = inferUncertaintyScore(dim.name, subTask);
      return {
        name: dim.label,
        score,
        weight: customWeight ?? dim.defaultWeight,
        details: this.generateUncertaintyDetail(score),
      };
    });

    const uncertainty = calculateWeightedAverage(uncertaintyFactors);

    // ---- 3. 熟悉度调整因子 ----
    let familiarityAdjustment = 1.0;

    if (this.options.familiarityEnabled && ctx.filePaths && ctx.filePaths.length > 0) {
      const gitStats = fetchGitHistory(ctx.filePaths, analysisDays);
      familiarityAdjustment = calculateFamiliarityAdjustment(
        gitStats.commitCount,
        gitStats.authorCount,
        gitStats.lastCommitDaysAgo,
        analysisDays,
      );
    }

    // ---- 4. 组装结果 ----
    const assessment: ComplexityAssessment = {
      technicalComplexity: Math.round(technicalComplexity),
      uncertainty: Math.round(uncertainty),
      familiarityAdjustment,
      factors: [...technicalFactors, ...uncertaintyFactors],
      rationale: '',
    };

    assessment.rationale = generateRationale(assessment);

    return assessment;
  }

  private generateTechnicalDetail(score: number): string {
    const detailMap: Record<number, string> = {
      1: '代码结构清晰，改动范围小',
      2: '有一定复杂度但可控',
      3: '中等复杂度，需仔细设计',
      4: '涉及多个模块，需要协调',
      5: '高复杂度遗留系统或跨层改动',
    };
    return detailMap[score] ?? '常规情况';
  }

  private generateUncertaintyDetail(score: number): string {
    const detailMap: Record<number, string> = {
      1: '需求明确，风险可控',
      2: '有少量不确定因素',
      3: '存在一定风险点',
      4: '多个不确定来源',
      5: '高度不确定，需进一步调研',
    };
    return detailMap[score] ?? '常规情况';
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建子任务复杂度评估器实例
 *
 * 对需求解析器产出的 SubTask 进行技术复杂度和不确定度双重评估。
 * 评估维度涵盖代码库复杂度、架构影响范围、新技术引入、数据迁移、集成点数量
 * 等技术维度，以及需求清晰度、外部依赖风险、团队经验、范围蔓延风险等不确定度维度。
 * 可选启用基于 Git 历史的团队熟悉度调整因子。
 *
 * @param options - 可选配置项
 * @param options.customWeights - 自定义维度权重，格式: { 'technical.维度名': weight } 或 { 'uncertainty.维度名': weight }
 * @param options.gitHistoryDays - Git 历史分析窗口（天），默认 90 天
 * @param options.familiarityEnabled - 是否启用基于 Git 的熟悉度调整，默认 true
 * @returns 复杂度评估器实例，提供 assess 方法
 * @example
 * ```ts
 * const scorer = createComplexityScorer({
 *   gitHistoryDays: 60,
 *   familiarityEnabled: true,
 *   customWeights: {
 *     'technical.codebase-complexity': 0.30, // 提高代码库复杂度的权重
 *   },
 * });
 *
 * const assessment = scorer.assess(subTask, {
 *   filePaths: ['src/services/payment.ts'],
 *   gitHistoryDays: 60,
 * });
 *
 * console.log(assessment.technicalComplexity); // 1-5 分的技术复杂度
 * console.log(assessment.uncertainty); // 1-5 分的不确定度
 * console.log(assessment.familiarityAdjustment); // 0.5-1.5 的熟悉度调整因子
 * console.log(assessment.rationale); // 评分理由说明
 * ```
 */
export function createComplexityScorer(options?: ScorerOptions): ComplexityScorer {
  return new DefaultComplexityScorer(options);
}
