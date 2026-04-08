import type { SubTask as BaseSubTask, CostEstimate } from '../shared/types.js';

export interface ParserOptions {
  maxSubTaskSize?: number;
  minSubTaskSize?: number;
  defaultGranularity?: 'fine' | 'coarse' | 'auto';
}

export interface ParseOptions {
  context?: string;
  domain?: string;
}

export type FeaturePointType = 'crud' | 'integration' | 'ui' | 'algorithm' | 'data' | 'auth' | 'other';
export type FeaturePriority = 'must-have' | 'should-have' | 'nice-to-have';
export type SubTaskType =
  | 'setup'
  | 'schema-change'
  | 'api-endpoint'
  | 'business-logic'
  | 'ui-component'
  | 'integration'
  | 'testing'
  | 'documentation'
  | 'deployment';

export interface FeaturePoint {
  id: string;
  description: string;
  type: FeaturePointType;
  priority: FeaturePriority;
  acceptanceCriteria?: string[];
}

export interface NonFunctionalReq {
  id: string;
  category: 'performance' | 'security' | 'scalability' | 'reliability' | 'maintainability' | 'usability';
  description: string;
  priority: FeaturePriority;
}

export interface ParsedSubTask {
  id: string;
  parentId?: string;
  title: string;
  description: string;
  type: SubTaskType;
  estimatedComplexity: 1 | 2 | 3 | 4 | 5;
  complexity: BaseSubTask['complexity'];
  uncertainty: BaseSubTask['uncertainty'];
  dependencies: string[];
  involvedModules: string[];
  acceptanceCriteria?: string[];
  estimates?: CostEstimate;
}

export interface DependencyNode {
  id: string;
  dependencies: string[];
}

export interface DependencyGraph {
  nodes: DependencyNode[];
  hasCycle: boolean;
  topologicalOrder: string[];
}

export interface RequirementMetadata {
  complexity: 'simple' | 'medium' | 'complex';
  clarity: 'clear' | 'moderate' | 'vague';
  estimatedSubTasks: number;
  confidence: number;
}

export interface ParsedRequirement {
  id: string;
  originalText: string;
  featurePoints: FeaturePoint[];
  nonFunctionalRequirements: NonFunctionalReq[];
  subTasks: ParsedSubTask[];
  dependencyGraph: DependencyGraph;
  metadata: RequirementMetadata;
}

export interface RequirementParser {
  parse(requirementText: string, options?: ParseOptions): ParsedRequirement;
}

const FEATURE_PATTERNS: Record<FeaturePointType, RegExp> = {
  crud: /(?:create|read|update|delete|add|edit|remove|list|get|post|put|增|删|改|查|新增|编辑|删除|列表|获取|CRUD)/i,
  integration: /(?:api|webhook|third-party|external|integrate|connect|对接|集成|接入|第三方|外部)/i,
  ui: /(?:page|screen|component|button|form|table|dialog|modal|view|display|render|页面|组件|按钮|表单|表格|弹窗|对话框|展示|显示|渲染)/i,
  algorithm: /(?:calculate|compute|process|parse|transform|generate|analyze|search|sort|filter|计算|处理|解析|转换|生成|分析|搜索|排序|筛选)/i,
  data: /(?:database|storage|cache|query|migration|schema|model|entity|record|数据库|存储|缓存|查询|迁移|模型|实体|记录)/i,
  auth: /(?:login|register|auth|permission|role|access|token|session|oauth|登录|注册|认证|权限|角色|访问)/i,
  other: /(?:.+)/s,
};

const NFR_PATTERNS: Record<NonFunctionalReq['category'], RegExp> = {
  performance: /(?:performance|speed|latency|throughput|response.time|slow|fast|性能|响应速度|延迟|吞吐量)/i,
  security: /(?:security|encrypt|auth|permission|vulnerable|safe|安全|加密|认证|权限|漏洞|防护)/i,
  scalability: /(?:scalable|scale|concurrent|load|high.availability|可扩展|并发|负载|高可用)/i,
  reliability: /(?:reliable|fault.tolerant|backup|recover|error.handling|可靠性|容错|备份|恢复|异常处理)/i,
  maintainability: /(?:maintainable|readable|testable|document|code.quality|可维护|可读|可测试|文档|代码质量)/i,
  usability: /(?:user.friendly|intuitive|accessible|ux|experience|易用|友好|用户体验|无障碍)/i,
};

const PRIORITY_KEYWORDS: { keywords: RegExp; priority: FeaturePriority }[] = [
  { keywords: /(?:必须|必需|must|required|critical|p0|核心|关键)/i, priority: 'must-have' },
  { keywords: /(?:应该|应当|should|important|p1|重要|建议)/i, priority: 'should-have' },
  { keywords: /(?:可以|可选|optional|nice.to.have|p2|最好|希望)/i, priority: 'nice-to-have' },
];

const DEFAULT_OPTIONS: Required<ParserOptions> = {
  maxSubTaskSize: 2,
  minSubTaskSize: 0.5,
  defaultGranularity: 'auto',
} as const;

let taskIdCounter = 0;
let featureIdCounter = 0;

function generateTaskId(): string {
  taskIdCounter += 1;
  return `task-${Date.now()}-${taskIdCounter}`;
}

function generateFeatureId(): string {
  featureIdCounter += 1;
  return `feat-${Date.now()}-${featureIdCounter}`;
}

function generateRequirementId(): string {
  return `req-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
}

function splitIntoSegments(text: string): string[] {
  const rawSegments = text.split(/(?<=[。！？.!?；;\n])\s*/).filter((s) => s.trim().length > 0);
  if (rawSegments.length === 0) return [text];
  const merged: string[] = [];
  let buffer = '';
  for (const seg of rawSegments) {
    if (buffer.length + seg.length > 200 && buffer.length > 20) {
      merged.push(buffer.trim());
      buffer = seg;
    } else {
      buffer += (buffer ? ' ' : '') + seg;
    }
  }
  if (buffer.trim()) merged.push(buffer.trim());
  return merged.length > 0 ? merged : [text];
}

function detectFeatureType(segment: string): FeaturePointType {
  let bestMatch: FeaturePointType = 'other';
  let maxScore = 0;
  for (const [type, pattern] of Object.entries(FEATURE_PATTERNS)) {
    const matches = segment.match(pattern);
    if (matches) {
      const score = matches.reduce((sum, m) => sum + m.length, 0);
      if (score > maxScore) {
        maxScore = score;
        bestMatch = type as FeaturePointType;
      }
    }
  }
  return bestMatch;
}

function detectPriority(text: string): FeaturePriority {
  for (const { keywords, priority } of PRIORITY_KEYWORDS) {
    if (keywords.test(text)) return priority;
  }
  return 'should-have';
}

function extractFeaturePoints(segments: string[]): FeaturePoint[] {
  const points: FeaturePoint[] = [];
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (trimmed.length < 4) continue;
    const type = detectFeatureType(trimmed);
    const priority = detectPriority(trimmed);
    points.push({
      id: generateFeatureId(),
      description: trimmed,
      type,
      priority,
    });
  }
  return points;
}

function extractNonFunctionalReqs(text: string): NonFunctionalReq[] {
  const reqs: NonFunctionalReq[] = [];
  const segments = splitIntoSegments(text);
  for (const segment of segments) {
    for (const [category, pattern] of Object.entries(NFR_PATTERNS)) {
      if (pattern.test(segment)) {
        reqs.push({
          id: generateFeatureId(),
          category: category as NonFunctionalReq['category'],
          description: segment.trim(),
          priority: detectPriority(segment),
        });
        break;
      }
    }
  }
  return reqs;
}

function mapFeatureToSubTaskTypes(featureType: FeaturePointType): SubTaskType[] {
  const mapping: Record<FeaturePointType, SubTaskType[]> = {
    crud: ['schema-change', 'api-endpoint', 'business-logic'],
    integration: ['integration', 'business-logic'],
    ui: ['ui-component', 'api-endpoint'],
    algorithm: ['business-logic', 'schema-change'],
    data: ['schema-change', 'api-endpoint'],
    auth: ['schema-change', 'api-endpoint', 'business-logic'],
    other: ['business-logic', 'api-endpoint'],
  };
  return mapping[featureType] ?? mapping.other;
}

function estimateInitialComplexity(featureType: FeaturePointType, textLength: number): 1 | 2 | 3 | 4 | 5 {
  const baseComplexity: Record<FeaturePointType, number> = {
    crud: 2,
    integration: 3,
    ui: 3,
    algorithm: 4,
    data: 2,
    auth: 3,
    other: 2,
  };
  let complexity = baseComplexity[featureType] ?? 2;
  if (textLength > 100) complexity = Math.min(5, complexity + 1);
  if (textLength < 30) complexity = Math.max(1, complexity - 1);
  return complexity as 1 | 2 | 3 | 4 | 5;
}

function mapComplexityToGrade(level: 1 | 2 | 3 | 4 | 5): { complexity: BaseSubTask['complexity']; uncertainty: BaseSubTask['uncertainty'] } {
  const gradeMap: Record<1 | 2 | 3 | 4 | 5, { complexity: BaseSubTask['complexity']; uncertainty: BaseSubTask['uncertainty'] }> = {
    1: { complexity: 'trivial', uncertainty: 'low' },
    2: { complexity: 'simple', uncertainty: 'low' },
    3: { complexity: 'moderate', uncertainty: 'medium' },
    4: { complexity: 'complex', uncertainty: 'medium' },
    5: { complexity: 'very-complex', uncertainty: 'high' },
  };
  return gradeMap[level];
}

function inferInvolvedModules(featureType: FeaturePointType, description: string): string[] {
  const modules: string[] = [];
  const moduleKeywords: Array<{ keywords: RegExp; module: string }> = [
    { keywords: /(?:用户|user|account)/i, module: 'user-module' },
    { keywords: /(?:订单|order|purchase)/i, module: 'order-module' },
    { keywords: /(?:支付|payment|pay)/i, module: 'payment-module' },
    { keywords: /(?:商品|product|item|goods)/i, module: 'product-module' },
    { keywords: /(?:消息|message|notification|notify)/i, module: 'notification-module' },
    { keywords: /(?:报告|report|dashboard|统计|analytics)/i, module: 'report-module' },
    { keywords: /(?:文件|file|upload|download|图片|image)/i, module: 'file-module' },
    { keywords: /(?:数据库|database|storage|cache)/i, module: 'data-layer' },
    { keywords: /(?:API|接口|endpoint|route)/i, module: 'api-layer' },
    { keywords: /(?:前端|frontend|页面|page|UI|组件|component)/i, module: 'frontend' },
  ];
  for (const { keywords, module } of moduleKeywords) {
    if (keywords.test(description)) modules.push(module);
  }
  if (modules.length === 0) {
    const defaultByType: Partial<Record<FeaturePointType, string>> = {
      crud: 'api-layer',
      integration: 'integration-layer',
      ui: 'frontend',
      algorithm: 'service-layer',
      data: 'data-layer',
      auth: 'auth-module',
    };
    const defaultModule = defaultByType[featureType];
    if (defaultModule) modules.push(defaultModule);
  }
  return [...new Set(modules)];
}

function buildAcceptanceCriteria(featureType: FeaturePointType, description: string): string[] {
  const criteriaTemplates: Partial<Record<FeaturePointType, string[]>> = {
    crud: [`能够成功${description.includes('增') || /create|add/i.test(description) ? '创建' : ''}${description.includes('删') || /delete|remove/i.test(description) ? '删除' : ''}数据`, '输入验证正常工作', '错误场景有明确提示'],
    integration: ['第三方服务调用成功', '超时和重试机制正常', '返回数据格式符合预期'],
    ui: ['界面渲染正确', '交互响应正常', '不同屏幕尺寸适配良好'],
    algorithm: ['计算结果准确', '边界条件处理正确', '性能满足要求'],
    data: ['数据模型设计合理', '查询性能达标', '数据一致性得到保证'],
    auth: ['身份验证流程正确', '权限控制生效', '会话管理安全'],
  };
  return criteriaTemplates[featureType] ?? ['功能正常运行', '代码通过 lint 检查'];
}

function decomposeFeatureToPoint(
  feature: FeaturePoint,
  granularity: ParserOptions['defaultGranularity'],
  index: number,
): ParsedSubTask[] {
  const taskTypes = mapFeatureToSubTaskTypes(feature.type);
  const tasks: ParsedSubTask[] = [];

  if (granularity === 'coarse') {
    const estComplexity = estimateInitialComplexity(feature.type, feature.description.length);
    const { complexity: taskComplexity, uncertainty } = mapComplexityToGrade(estComplexity);
    const mainTask: ParsedSubTask = {
      id: generateTaskId(),
      title: `实现 ${feature.description.substring(0, 30)}...`,
      description: feature.description,
      type: taskTypes[0] ?? 'business-logic',
      estimatedComplexity: estComplexity,
      complexity: taskComplexity,
      uncertainty,
      dependencies: [],
      involvedModules: inferInvolvedModules(feature.type, feature.description),
      acceptanceCriteria: buildAcceptanceCriteria(feature.type, feature.description),
    };
    tasks.push(mainTask);
    return tasks;
  }

  const needsSetup = feature.type === 'data' || feature.type === 'auth';
  if (needsSetup && granularity !== 'fine') {
    const { complexity: taskComplexity, uncertainty } = mapComplexityToGrade(2);
    const setupTask: ParsedSubTask = {
      id: generateTaskId(),
      title: `${feature.type === 'data' ? '数据模型' : '认证体系'}初始化`,
      description: `为 ${feature.description} 准备基础环境`,
      type: 'setup',
      estimatedComplexity: 2,
      complexity: taskComplexity,
      uncertainty,
      dependencies: [],
      involvedModules: inferInvolvedModules(feature.type, feature.description),
    };
    tasks.push(setupTask);
  }

  for (let i = 0; i < taskTypes.length; i++) {
    const taskType = taskTypes[i];
    const isFineGrained = granularity === 'fine';

    if (!isFineGrained && i > 0 && taskType === tasks[tasks.length - 1]?.type) continue;

    const taskTitleMap: Partial<Record<SubTaskType, string>> = {
      'schema-change': `设计/变更数据模型 - ${feature.description.substring(0, 20)}`,
      'api-endpoint': `开发 API 接口 - ${feature.description.substring(0, 20)}`,
      'business-logic': `实现业务逻辑 - ${feature.description.substring(0, 20)}`,
      'ui-component': `开发 UI 组件 - ${feature.description.substring(0, 20)}`,
      integration: `集成第三方服务 - ${feature.description.substring(0, 20)}`,
    };

    const estComplexity = estimateInitialComplexity(feature.type, feature.description.length);
    const { complexity: taskComplexity, uncertainty } = mapComplexityToGrade(estComplexity);
    const safeTaskType: SubTaskType = taskType ?? 'business-logic';
    const fallbackTitle = `子任务 ${index + 1}.${i + 1}: ${feature.description.substring(0, 25)}`;
    const task: ParsedSubTask = {
      id: generateTaskId(),
      title: (taskTitleMap as Record<SubTaskType, string>)[safeTaskType] ?? fallbackTitle,
      description: feature.description,
      type: safeTaskType,
      estimatedComplexity: estComplexity,
      complexity: taskComplexity,
      uncertainty,
      dependencies: [],
      involvedModules: inferInvolvedModules(feature.type, feature.description),
      acceptanceCriteria: buildAcceptanceCriteria(feature.type, feature.description),
    };

    if (tasks.length > 0) {
      const lastTask = tasks[tasks.length - 1];
      if (lastTask) {
        task.dependencies.push(lastTask.id);
      }
    }

    tasks.push(task);
  }

  if (granularity === 'fine') {
    const { complexity: taskComplexity, uncertainty } = mapComplexityToGrade(2);
    const testTask: ParsedSubTask = {
      id: generateTaskId(),
      title: `编写单元测试 - ${feature.description.substring(0, 20)}`,
      description: `为 ${feature.description} 编写测试用例`,
      type: 'testing',
      estimatedComplexity: 2,
      complexity: taskComplexity,
      uncertainty,
      dependencies: [tasks[tasks.length - 1]?.id].filter(Boolean) as string[],
      involvedModules: inferInvolvedModules(feature.type, feature.description),
    };
    tasks.push(testTask);
  }

  return tasks;
}

function buildDependencyGraph(subTasks: ParsedSubTask[]): DependencyGraph {
  const nodes: DependencyNode[] = subTasks.map((task) => ({
    id: task.id,
    dependencies: task.dependencies,
  }));

  const visited = new Set<string>();
  const recursionStack = new Set<string>();
  let hasCycle = false;

  function dfs(nodeId: string): boolean {
    visited.add(nodeId);
    recursionStack.add(nodeId);
    const node = nodes.find((n) => n.id === nodeId);
    if (node) {
      for (const depId of node.dependencies) {
        if (!visited.has(depId)) {
          if (dfs(depId)) return true;
        } else if (recursionStack.has(depId)) {
          return true;
        }
      }
    }
    recursionStack.delete(nodeId);
    return false;
  }

  for (const node of nodes) {
    if (!visited.has(node.id)) {
      if (dfs(node.id)) {
        hasCycle = true;
        break;
      }
    }
  }

  if (hasCycle) {
    for (const task of subTasks) {
      task.dependencies = task.dependencies.filter((depId) => {
        const depTask = subTasks.find((t) => t.id === depId);
        if (!depTask) return false;
        return !depTask.dependencies.includes(task.id);
      });
    }
  }

  const inDegree = new Map<string, number>();
  for (const task of subTasks) {
    inDegree.set(task.id, 0);
  }
  for (const task of subTasks) {
    for (const depId of task.dependencies) {
      inDegree.set(depId, (inDegree.get(depId) ?? 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, degree] of inDegree) {
    if (degree === 0) queue.push(id);
  }

  const topologicalOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    const currentTask = subTasks.find((t) => t.id === current);
    if (currentTask) {
      for (const depId of currentTask.dependencies) {
        inDegree.set(depId, (inDegree.get(depId) ?? 1) - 1);
        if ((inDegree.get(depId) ?? 0) === 0) {
          queue.push(depId);
        }
      }
    }
  }

  return {
    nodes: nodes.map((n) => ({
      ...n,
      dependencies: subTasks.find((t) => t.id === n.id)?.dependencies ?? n.dependencies,
    })),
    hasCycle: topologicalOrder.length !== subTasks.length,
    topologicalOrder,
  };
}

function assessMetadata(
  originalText: string,
  featurePoints: FeaturePoint[],
  subTasks: ParsedSubTask[],
): RequirementMetadata {
  const textLength = originalText.length;
  const segmentCount = splitIntoSegments(originalText).length;
  const avgSegmentLength = textLength / Math.max(segmentCount, 1);

  let clarity: RequirementMetadata['clarity'] = 'clear';
  if (avgSegmentLength > 80 || /(?:等等|之类|大概|可能|或许|some|etc|maybe)/i.test(originalText)) {
    clarity = 'vague';
  } else if (avgSegmentLength > 50 || segmentCount < 2) {
    clarity = 'moderate';
  }

  let complexity: RequirementMetadata['complexity'] = 'simple';
  const totalComplexity = subTasks.reduce((sum, t) => sum + t.estimatedComplexity, 0);
  const uniqueTypes = new Set(subTasks.map((t) => t.type));
  if (totalComplexity > 15 || uniqueTypes.size > 5 || featurePoints.length > 6) {
    complexity = 'complex';
  } else if (totalComplexity > 8 || uniqueTypes.size > 3 || featurePoints.length > 3) {
    complexity = 'medium';
  }

  const confidence = Math.min(1, Math.max(0.3,
    0.4 +
    (clarity === 'clear' ? 0.2 : clarity === 'moderate' ? 0.1 : 0) +
    (featurePoints.length > 0 ? 0.15 : 0) +
    (subTasks.length > 0 ? 0.15 : 0) -
    (originalText.length < 20 ? 0.1 : 0) -
    (complexity === 'complex' ? 0.1 : 0),
  ));

  return {
    complexity,
    clarity,
    estimatedSubTasks: subTasks.length,
    confidence: Math.round(confidence * 100) / 100,
  };
}

function applyDependencyRules(subTasks: ParsedSubTask[]): void {
  const setupTasks = subTasks.filter((t) => t.type === 'setup');
  const schemaTasks = subTasks.filter((t) => t.type === 'schema-change');
  const apiTasks = subTasks.filter((t) => t.type === 'api-endpoint');
  const logicTasks = subTasks.filter((t) => t.type === 'business-logic');
  const testTasks = subTasks.filter((t) => t.type === 'testing');
  const deployTasks = subTasks.filter((t) => t.type === 'deployment');

  for (const schemaTask of schemaTasks) {
    schemaTask.dependencies = schemaTask.dependencies.filter(
      (depId) => !setupTasks.some((s) => s.id === depId),
    );
  }

  for (const apiTask of apiTasks) {
    const missingSchemaDep = schemaTasks.some((s) => s.id !== apiTask.id && !apiTask.dependencies.includes(s.id));
    if (missingSchemaDep && schemaTasks.length > 0) {
      const schemaDep = schemaTasks.find((s) => s.id !== apiTask.id);
      if (schemaDep && !apiTask.dependencies.includes(schemaDep.id)) {
        apiTask.dependencies.unshift(schemaDep.id);
      }
    }
  }

  for (const logicTask of logicTasks) {
    const hasApiDep = apiTasks.some((a) => logicTask.dependencies.includes(a.id));
    const hasSchemaDep = schemaTasks.some((s) => logicTask.dependencies.includes(s.id));
    if (!hasApiDep && apiTasks.length > 0) {
      const nearestApi = apiTasks.find((a) => a.id !== logicTask.id);
      if (nearestApi && !logicTask.dependencies.includes(nearestApi.id)) {
        logicTask.dependencies.push(nearestApi.id);
      }
    }
    if (!hasSchemaDep && schemaTasks.length > 0 && apiTasks.length === 0) {
      const schemaDep = schemaTasks.find((s) => s.id !== logicTask.id);
      if (schemaDep && !logicTask.dependencies.includes(schemaDep.id)) {
        logicTask.dependencies.push(schemaDep.id);
      }
    }
  }

  for (const testTask of testTasks) {
    const targetTask = [...apiTasks, ...logicTasks, ...schemaTasks].find(
      (t) => t.id !== testTask.id && !testTask.dependencies.includes(t.id),
    );
    if (targetTask && !testTask.dependencies.includes(targetTask.id)) {
      if (!testTask.dependencies.includes(targetTask.id)) {
        testTask.dependencies.push(targetTask.id);
      }
    }
  }

  for (const deployTask of deployTasks) {
    const allDevTasks = subTasks.filter(
      (t) => t.id !== deployTask.id &&
      !['deployment', 'documentation'].includes(t.type),
    );
    for (const devTask of allDevTasks) {
      if (!deployTask.dependencies.includes(devTask.id)) {
        deployTask.dependencies.push(devTask.id);
      }
    }
  }

  for (const task of subTasks) {
    task.dependencies = [...new Set(task.dependencies)];
  }
}

/**
 * 创建需求解析器实例
 *
 * 将自然语言需求文本解析为结构化的功能点（FeaturePoint）、非功能需求、
 * 子任务（SubTask）列表及依赖关系图。是 Cost Estimator 管线的入口组件，
 * 为后续的复杂度评估和 PERT 估算提供结构化输入。
 *
 * 解析能力：
 * - 功能点分类识别（CRUD/集成/UI/算法/数据/认证等 7 类）
 * - 优先级推断（must-have / should-have / nice-to-have）
 * - 子任务分解与依赖关系构建
 * - 元数据评估（复杂度、清晰度、置信度）
 *
 * @param options - 可选配置项
 * @param options.maxSubTaskSize - 单子任务最大规模系数，默认 2
 * @param options.minSubTaskSize - 单子任务最小规模系数，默认 0.5
 * @param options.defaultGranularity - 默认分解粒度，'fine'(细粒度) | 'coarse'(粗粒度) | 'auto'(自动)，默认 'auto'
 * @returns 需求解析器实例，提供 parse 方法
 * @example
 * ```ts
 * const parser = createRequirementParser({ defaultGranularity: 'fine' });
 *
 * const result = parser.parse('实现用户注册功能，支持邮箱验证和手机号注册', {
 *   context: '电商平台的用户模块',
 *   domain: 'e-commerce',
 * });
 *
 * console.log(result.featurePoints); // 识别的功能点列表
 * console.log(result.subTasks); // 分解后的子任务
 * console.log(result.dependencyGraph); // 任务依赖关系图（含拓扑排序）
 * console.log(result.metadata.confidence); // 解析置信度 (0-1)
 * ```
 */
export function createRequirementParser(options?: ParserOptions): RequirementParser {
  const config: Required<ParserOptions> = {
    maxSubTaskSize: options?.maxSubTaskSize ?? DEFAULT_OPTIONS.maxSubTaskSize,
    minSubTaskSize: options?.minSubTaskSize ?? DEFAULT_OPTIONS.minSubTaskSize,
    defaultGranularity: options?.defaultGranularity ?? DEFAULT_OPTIONS.defaultGranularity,
  };

  function determineGranularity(featurePoints: FeaturePoint[]): 'fine' | 'coarse' | 'auto' {
    if (config.defaultGranularity !== 'auto') return config.defaultGranularity;
    if (featurePoints.length <= 2) return 'fine';
    if (featurePoints.length >= 6) return 'coarse';
    return 'fine';
  }

  function parse(requirementText: string, _parseOptions?: ParseOptions): ParsedRequirement {
    if (!requirementText || typeof requirementText !== 'string') {
      return {
        id: generateRequirementId(),
        originalText: requirementText ?? '',
        featurePoints: [],
        nonFunctionalRequirements: [],
        subTasks: [],
        dependencyGraph: { nodes: [], hasCycle: false, topologicalOrder: [] },
        metadata: {
          complexity: 'simple',
          clarity: 'vague',
          estimatedSubTasks: 0,
          confidence: 0,
        },
      };
    }

    const trimmedText = requirementText.trim();
    const segments = splitIntoSegments(trimmedText);
    const featurePoints = extractFeaturePoints(segments);
    const nonFunctionalRequirements = extractNonFunctionalReqs(trimmedText);
    const granularity = determineGranularity(featurePoints);

    const allSubTasks: ParsedSubTask[] = [];
    for (let i = 0; i < featurePoints.length; i++) {
      const feature = featurePoints[i];
      if (!feature) continue;
      const tasks = decomposeFeatureToPoint(feature, granularity, i);
      for (const task of tasks) {
        task.parentId = feature.id;
      }
      allSubTasks.push(...tasks);
    }

    applyDependencyRules(allSubTasks);

    const dependencyGraph = buildDependencyGraph(allSubTasks);
    const metadata = assessMetadata(trimmedText, featurePoints, allSubTasks);

    return {
      id: generateRequirementId(),
      originalText: trimmedText,
      featurePoints,
      nonFunctionalRequirements,
      subTasks: allSubTasks,
      dependencyGraph,
      metadata,
    };
  }

  return { parse };
}
