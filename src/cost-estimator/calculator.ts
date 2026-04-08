import type { SubTask } from '../shared/types.js';
import type { SubTaskType, ComplexityAssessment } from './scorer.js';

// ==================== 核心接口定义 ====================

export interface TaskEstimate {
  taskId: string;
  optimistic: number;
  pessimistic: number;
  likely: number;
  expected: number;
  stdDev: number;
  confidenceInterval: [number, number];
  familiarityAdjusted: number;
}

export interface DependencyGraph {
  [taskId: string]: string[]; // taskId -> 依赖的任务ID列表
}

export interface ProjectEstimate {
  totalOptimistic: number;
  totalPessimistic: number;
  totalLikely: number;
  totalExpected: number;
  totalStdDev: number;
  confidenceInterval: [number, number];
  criticalPath: string[];
  parallelismFactor: number;
  adjustedTotalExpected: number;
}

export interface PertCalculator {
  calculate(subTask: SubTask, assessment: ComplexityAssessment): TaskEstimate;
  calculateProject(taskEstimates: TaskEstimate[], dependencies?: DependencyGraph): ProjectEstimate;
}

// ==================== 任务类型基础工时配置 ====================
// 每种任务类型的 { min, mode, max } 工时（单位：天）
// 这些值基于行业经验设定，可通过配置覆盖

const TYPE_BASE_HOURS: Record<SubTaskType, { min: number; mode: number; max: number }> = {
  setup:          { min: 0.25, mode: 0.5,  max: 1.0 },
  'schema-change':{ min: 0.5,  mode: 1.0,  max: 2.0 },
  'api-endpoint': { min: 0.5,  mode: 1.5, max: 3.0 },
  'business-logic':{ min: 0.5,  mode: 2.0, max: 4.0 },
  'ui-component': { min: 0.25, mode: 1.0, max: 2.0 },
  integration:    { min: 1.0,  mode: 2.0, max: 4.0 },
  testing:        { min: 0.25, mode: 0.5, max: 1.5 },
  documentation:  { min: 0.25, mode: 0.5, max: 1.0 },
  deployment:     { min: 0.25, mode: 0.5, max: 1.5 },
};

// ==================== 复杂度乘数表 ====================
// index = score - 1（即复杂度 1 对应 index 0）
// 值含义：复杂度越高，工时乘数越大

const COMPLEXITY_MULTIPLIER: readonly number[] = Object.freeze([0.7, 0.85, 1.0, 1.3, 1.7]);

// ==================== PERT 公式常量 ====================
// PERT (Program Evaluation and Review Technique) 核心公式：
// - Expected (E) = (O + 4M + P) / 6     — Beta 分布期望值
// - StdDev (σ)   = (P - O) / 6           — Beta 分布标准差
// - 置信区间     = [E - 2σ, E + 2σ]      — 约 95% 置信度

const PERT_WEIGHT_OPTIMISTIC = 1;
const PERT_WEIGHT_LIKELY = 4;
const PERT_WEIGHT_PESSIMISTIC = 1;
const PERT_TOTAL_WEIGHT = PERT_WEIGHT_OPTIMISTIC + PERT_WEIGHT_LIKELY + PERT_WEIGHT_PESSIMISTIC; // = 6
const CONFIDENCE_SIGMAS = 2; // 2σ ≈ 95% 置信区间

// ==================== 不确定度影响因子 ====================
// 基于 PERT 方法的经验公式参数
// 用于调整乐观/悲观估计的范围宽度，不确定度越高，范围越宽

/**
 * 不确定度对乐观估计的收缩系数
 *
 * 公式：optimistic = base_min × multiplier × (1 - uncertaintyFactor × UNCERTAINTY_OPTIMISTIC_FACTOR)
 * - 不确定度越低（接近 0），乐观估计越接近基础最小值（更"乐观"）
 * - 不确定度越高（接近 1），乐观估计被进一步压缩（更保守）
 *
 * 设定为 0.1 的原因：乐观估计本身已是下限，不宜过度收缩，
 * 避免产生不切实际的低估值。该值基于 PMBOK 指南中三点估算的经验建议。
 */
const UNCERTAINTY_OPTIMISTIC_FACTOR = 0.1;

/**
 * 不确定度对悲观估计的扩张系数
 *
 * 公式：pessimistic = base_max × multiplier × (1 + uncertaintyFactor × UNCERTAINTY_PESSIMISTIC_FACTOR)
 * - 不确定度越高，悲观估计越保守（上浮更多）
 * - 反映了未知风险对工期估算的负面影响
 *
 * 设定为 0.2 的原因：悲观估计应比乐观估计对不确定度更敏感，
 * 符合风险偏斜原则（Risk Bias）——宁可高估不可低估。
 * 该值约为 OPTIMISTIC_FACTOR 的 2 倍，体现非对称风险分布。
 */
const UNCERTAINTY_PESSIMISTIC_FACTOR = 0.2;

// ==================== 并行度调整系数 ====================
// 项目级总工期的并行缩减经验公式参数

/**
 * 并行度调整公式的基准偏移量
 *
 * 公式：parallelReduced = totalExpected × (PARALLEL_BASE_WEIGHT + parallelismFactor × PARALLEL_SCALE_WEIGHT)
 * - 当 parallelismFactor = 1（全串行）时，调整系数 = 1.0（无缩减）
 * - 当 parallelismFactor → 0（高度并行）时，调整系数 = 0.4（最大缩减至 40%）
 *
 * 0.4 代表即使完全并行也无法低于 40% 的理论下限，
 * 考虑了任务切换开销、通信成本、资源竞争等实际约束。
 */
const PARALLEL_BASE_WEIGHT = 0.4;

/**
 * 并行度因子的缩放权重
 *
 * 与 PARALLEL_BASE_WEIGHT 配合使用，二者之和为 1.0。
 * 控制并行度因子对最终工期的线性影响程度。
 */
const PARALLEL_SCALE_WEIGHT = 0.6;

// ==================== 任务类型推断 ====================
// 从 SubTask.description 中启发式推断任务类型

function inferSubTaskType(subTask: SubTask): SubTaskType {
  const desc = subTask.description.toLowerCase();

  if (desc.includes('环境') || desc.includes('初始化') || desc.includes('setup') || desc.includes('搭建')) return 'setup';
  if (desc.includes('schema') || desc.includes('数据库') || desc.includes('迁移') || desc.includes('migration')) return 'schema-change';
  if (desc.includes('api') || desc.includes('接口') || desc.includes('endpoint') || desc.includes('路由')) return 'api-endpoint';
  if (desc.includes('业务') || desc.includes('逻辑') || desc.includes('business') || desc.includes('规则') || desc.includes('计算')) return 'business-logic';
  if (desc.includes('ui') || desc.includes('组件') || desc.includes('界面') || desc.includes('页面') || desc.includes('component')) return 'ui-component';
  if (desc.includes('集成') || desc.includes('integration') || desc.includes('对接') || desc.includes('第三方')) return 'integration';
  if (desc.includes('测试') || desc.includes('test') || desc.includes('单元测试') || desc.includes('e2e')) return 'testing';
  if (desc.includes('文档') || desc.includes('document') || desc.includes('说明') || desc.includes('readme')) return 'documentation';
  if (desc.includes('部署') || desc.includes('deploy') || desc.includes('发布') || desc.includes('ci/cd')) return 'deployment';

  // 默认返回 business-logic（最常见的任务类型）
  return 'business-logic';
}

// ==================== 三点估算生成算法 ====================
// 基于复杂度评估结果自动生成乐观/悲观/最可能三点估算

function generateBaseEstimates(assessment: ComplexityAssessment, taskType: SubTaskType): {
  optimistic: number;
  pessimistic: number;
  likely: number;
} {
  const baseHours = TYPE_BASE_HOURS[taskType] ?? TYPE_BASE_HOURS['business-logic'];

  // 复杂度索引：确保在 [0, 4] 范围内
  const complexityIndex = Math.max(0, Math.min(4, assessment.technicalComplexity - 1));
  const multiplier = COMPLEXITY_MULTIPLIER[complexityIndex] ?? 1.0;

  // 不确定度影响因子
  const uncertaintyFactor = assessment.uncertainty / 5; // 归一化到 [0, 1]

  // 核心公式：
  // - optimistic = base_min × multiplier × (1 - uncertainty × 0.1)
  //   不确定度越低，乐观估计越接近基础最小值
  //
  // - likely = base_mode × multiplier
  //   最可能值主要由复杂度决定
  //
  // - pessimistic = base_max × multiplier × (1 + uncertainty × 0.2)
  //   不确定度越高，悲观估计越保守

  const optimistic = Math.max(0.05, baseHours.min * multiplier * (1 - uncertaintyFactor * UNCERTAINTY_OPTIMISTIC_FACTOR));
  const likely = Math.max(0.05, baseHours.mode * multiplier);
  const pessimistic = Math.max(likely + 0.05, baseHours.max * multiplier * (1 + uncertaintyFactor * UNCERTAINTY_PESSIMISTIC_FACTOR));

  // 四舍五入到 2 位小数，保持精度
  return {
    optimistic: Math.round(optimistic * 100) / 100,
    pessimistic: Math.round(pessimistic * 100) / 100,
    likely: Math.round(likely * 100) / 100,
  };
}

// ==================== PERT 计算 ====================

function calculatePertMetrics(optimistic: number, likely: number, pessimistic: number): {
  expected: number;
  stdDev: number;
  confidenceInterval: [number, number];
} {
  // 防御：确保 O <= M <= P
  const safeOptimistic = Math.min(optimistic, likely);
  const safePessimistic = Math.max(likely, pessimistic);

  // E = (O + 4M + P) / 6
  const expected = (safeOptimistic + PERT_WEIGHT_LIKELY * likely + safePessimistic) / PERT_TOTAL_WEIGHT;

  // σ = (P - O) / 6
  const stdDev = (safePessimistic - safeOptimistic) / PERT_TOTAL_WEIGHT;

  // 置信区间 [E - 2σ, E + 2σ]
  const confidenceInterval: [number, number] = [
    Math.max(0, Math.round((expected - CONFIDENCE_SIGMAS * stdDev) * 100) / 100),
    Math.round((expected + CONFIDENCE_SIGMAS * stdDev) * 100) / 100,
  ];

  return {
    expected: Math.round(expected * 100) / 100,
    stdDev: Math.round(stdDev * 100) / 100,
    confidenceInterval,
  };
}

// ==================== 关键路径算法 ====================
// 使用拓扑排序 + 动态规划求最长路径（关键路径）
// 关键路径上的任务决定了项目的最短完成时间

function findCriticalPath(tasks: TaskEstimate[], dependencies: DependencyGraph): string[] {
  if (tasks.length === 0) return [];

  // 构建 taskId -> expected 的映射
  const taskMap = new Map<string, TaskEstimate>();
  for (let i = 0; i < tasks.length; i += 1) {
    taskMap.set(tasks[i]!.taskId, tasks[i]!);
  }

  // 收集所有节点 ID
  const allTaskIds = new Set<string>();
  for (let i = 0; i < tasks.length; i += 1) {
    allTaskIds.add(tasks[i]!.taskId);
  }
  for (const deps of Object.values(dependencies)) {
    for (let i = 0; i < deps.length; i += 1) {
      allTaskIds.add(deps[i]!);
    }
  }

  // 计算入度
  const inDegree = new Map<string, number>();
  for (const id of allTaskIds) {
    inDegree.set(id, 0);
  }
  for (const [_, deps] of Object.entries(dependencies)) {
    for (let i = 0; i < deps.length; i += 1) {
      const depId = deps[i]!;
      inDegree.set(depId, (inDegree.get(depId) ?? 0) + 1);
    }
  }

  // 拓扑排序（Kahn 算法）
  const queue: string[] = [];
  for (const [id, degree] of inDegree.entries()) {
    if (degree === 0) queue.push(id);
  }

  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topoOrder.push(current);

    // 找出所有依赖 current 的任务
    for (const [taskId, deps] of Object.entries(dependencies)) {
      if (deps.includes(current)) {
        const newDegree = (inDegree.get(taskId) ?? 1) - 1;
        inDegree.set(taskId, newDegree);
        if (newDegree === 0) queue.push(taskId);
      }
    }
  }

  // 如果拓扑排序无法包含所有节点，说明存在环，退化为按 expected 降序
  if (topoOrder.length !== allTaskIds.size) {
    return [...tasks].sort((a, b) => b.expected - a.expected).map((t) => t.taskId).slice(0, Math.ceil(tasks.length * 0.3));
  }

  // 动态规划求最长路径
  // earliestStart[task] = 所有前置任务中最大的 (earliestFinish)
  // earliestFinish[task] = earliestStart[task] + expected[task]
  const earliestStart = new Map<string, number>();
  const predecessor = new Map<string, string | null>();

  for (let i = 0; i < topoOrder.length; i += 1) {
    const taskId = topoOrder[i]!;
    const deps = dependencies[taskId] ?? [];

    let maxFinish = 0;
    let pred: string | null = null;

    for (let j = 0; j < deps.length; j += 1) {
      const depId = deps[j]!;
      const depFinish = (earliestStart.get(depId) ?? 0) + (taskMap.get(depId)?.expected ?? 0);
      if (depFinish > maxFinish) {
        maxFinish = depFinish;
        pred = depId;
      }
    }

    earliestStart.set(taskId, maxFinish);
    predecessor.set(taskId, pred);
  }

  // 回溯找到终点（earliestFinish 最大的任务）
  let endTaskId = '';
  let maxFinishTime = -1;

  for (const [taskId, start] of earliestStart.entries()) {
    const finish = start + (taskMap.get(taskId)?.expected ?? 0);
    if (finish > maxFinishTime) {
      maxFinishTime = finish;
      endTaskId = taskId;
    }
  }

  // 从终点回溯到起点构建关键路径
  const criticalPath: string[] = [];
  let current: string | null = endTaskId;

  while (current !== null) {
    criticalPath.unshift(current);
    current = predecessor.get(current) ?? null;
  }

  return criticalPath;
}

// ==================== 并行度计算 ====================
// 分析依赖图中可以并行执行的任务比例
// parallelism_factor = sum(串行任务期望值) / sum(所有任务期望值)
// 值越小表示并行潜力越大

function calculateParallelismFactor(tasks: TaskEstimate[], _dependencies: DependencyGraph, criticalPath: string[]): number {
  if (tasks.length === 0) return 1.0;

  const totalExpected = tasks.reduce((sum, t) => sum + t.expected, 0);
  if (totalExpected <= 0) return 1.0;

  // 关键路径上的任务是纯串行的
  const criticalSet = new Set(criticalPath);
  let serialExpected = 0;

  for (let i = 0; i < tasks.length; i += 1) {
    if (criticalSet.has(tasks[i]!.taskId)) {
      serialExpected += tasks[i]!.expected;
    }
  }

  // parallelismFactor ∈ (0, 1]
  // 越接近 0 表示并行度越高（大量任务可并行）
  // 越接近 1 表示几乎全部串行
  const factor = serialExpected / totalExpected;

  return Math.round(Math.max(0.1, Math.min(1.0, factor)) * 100) / 100;
}

// ==================== 主计算引擎 ====================

class DefaultPertCalculator implements PertCalculator {
  calculate(subTask: SubTask, assessment: ComplexityAssessment): TaskEstimate {
    // 参数防御性校验
    if (!subTask || typeof subTask !== 'object') {
      throw new Error('calculate(): subTask 必须为有效的 SubTask 对象');
    }
    if (!assessment || typeof assessment !== 'object') {
      throw new Error('calculate(): assessment 必须为有效的 ComplexityAssessment 对象');
    }
    if (!subTask.id) {
      throw new Error('calculate(): subTask 缺少必要字段 id');
    }

    // 推断任务类型
    const taskType = inferSubTaskType(subTask);

    // 生成三点估算
    const baseEstimates = generateBaseEstimates(assessment, taskType);

    // 计算 PERT 指标
    const pertMetrics = calculatePertMetrics(
      baseEstimates.optimistic,
      baseEstimates.likely,
      baseEstimates.pessimistic,
    );

    // 应用熟悉度调整
    const familiarityAdjustment = assessment.familiarityAdjustment ?? 1.0;
    const familiarityAdjusted = Math.round(pertMetrics.expected * familiarityAdjustment * 100) / 100;

    return {
      taskId: subTask.id,
      optimistic: baseEstimates.optimistic,
      pessimistic: baseEstimates.pessimistic,
      likely: baseEstimates.likely,
      expected: pertMetrics.expected,
      stdDev: pertMetrics.stdDev,
      confidenceInterval: pertMetrics.confidenceInterval,
      familiarityAdjusted,
    };
  }

  calculateProject(taskEstimates: TaskEstimate[], dependencies?: DependencyGraph): ProjectEstimate {
    // 参数防御
    const safeTasks = Array.isArray(taskEstimates) ? taskEstimates : [];
    if (safeTasks.length === 0) {
      return {
        totalOptimistic: 0,
        totalPessimistic: 0,
        totalLikely: 0,
        totalExpected: 0,
        totalStdDev: 0,
        confidenceInterval: [0, 0],
        criticalPath: [],
        parallelismFactor: 1.0,
        adjustedTotalExpected: 0,
      };
    }

    const deps = dependencies ?? {};

    // 汇总各指标
    let totalOptimistic = 0;
    let totalPessimistic = 0;
    let totalLikely = 0;
    let totalExpected = 0;
    let sumVariance = 0; // 用于计算总体标准差（方差可加）

    for (let i = 0; i < safeTasks.length; i += 1) {
      const task = safeTasks[i]!;
      totalOptimistic += task.optimistic;
      totalPessimistic += task.pessimistic;
      totalLikely += task.likely;
      totalExpected += task.expected;
      sumVariance += task.stdDev * task.stdDev;
    }

    // 总体标准差 = sqrt(Σσ²)（独立变量方差的性质）
    const totalStdDev = Math.sqrt(sumVariance);

    const projectConfidenceInterval: [number, number] = [
      Math.max(0, Math.round((totalExpected - CONFIDENCE_SIGMAS * totalStdDev) * 100) / 100),
      Math.round((totalExpected + CONFIDENCE_SIGMAS * totalStdDev) * 100) / 100,
    ];

    // 关键路径分析
    const criticalPath = findCriticalPath(safeTasks, deps);

    // 并行度因子
    const parallelismFactor = calculateParallelismFactor(safeTasks, deps, criticalPath);

    // 调整后总期望（考虑并行度）：理论上限是 criticalPath 长度的总和
    // 这里使用简化模型：adjustedTotal = totalExpected × parallelismFactor + criticalPath 上的串行部分
    // 更直观的解释：parallelismFactor 越小，可并行的任务越多，总工期越短
    const criticalPathExpected = criticalPath.reduce((sum, id) => {
      const task = safeTasks.find((t) => t.taskId === id);
      return sum + (task?.expected ?? 0);
    }, 0);

    // 并行调整后的工期估算：取关键路径长度与按比例缩减值的较大者
    const parallelReduced = totalExpected * (PARALLEL_BASE_WEIGHT + parallelismFactor * PARALLEL_SCALE_WEIGHT); // 经验公式
    const adjustedTotalExpected = Math.round(Math.max(criticalPathExpected, parallelReduced) * 100) / 100;

    return {
      totalOptimistic: Math.round(totalOptimistic * 100) / 100,
      totalPessimistic: Math.round(totalPessimistic * 100) / 100,
      totalLikely: Math.round(totalLikely * 100) / 100,
      totalExpected: Math.round(totalExpected * 100) / 100,
      totalStdDev: Math.round(totalStdDev * 100) / 100,
      confidenceInterval: projectConfidenceInterval,
      criticalPath,
      parallelismFactor,
      adjustedTotalExpected,
    };
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建 PERT 估算计算器实例
 *
 * 基于 PERT（Program Evaluation and Review Technique）方法对子任务进行三点估算，
 * 生成乐观值(O)、最可能值(M)、悲观值(P)、期望值(E)、标准差(σ)和 95% 置信区间。
 * 支持项目级汇总，包含关键路径分析（拓扑排序 + 动态规划求最长路径）
 * 和并行度因子计算。
 *
 * 核心公式：
 * - Expected (E) = (O + 4M + P) / 6
 * - StdDev (σ) = (P - O) / 6
 * - 置信区间 = [E - 2σ, E + 2σ]（约 95% 置信度）
 *
 * @returns PERT 计算器实例，提供 calculate 和 calculateProject 方法
 * @example
 * ```ts
 * const calculator = createPertCalculator();
 *
 * // 单任务估算
 * const taskEstimate = calculator.calculate(subTask, complexityAssessment);
 * console.log(taskEstimate.expected); // 期望工时（天）
 * console.log(taskEstimate.confidenceInterval); // [min, max] 置信区间
 * console.log(taskEstimate.familiarityAdjusted); // 考虑团队熟悉度后的调整值
 *
 * // 项目级汇总（含关键路径和并行度分析）
 * const projectEstimate = calculator.calculateProject(taskEstimates, dependencyGraph);
 * console.log(projectEstimate.criticalPath); // 关键路径上的任务 ID 列表
 * console.log(projectEstimate.parallelismFactor); // 并行度因子 (0, 1]
 * console.log(projectEstimate.adjustedTotalExpected); // 考虑并行的总工期
 * ```
 */
export function createPertCalculator(): PertCalculator {
  return new DefaultPertCalculator();
}
