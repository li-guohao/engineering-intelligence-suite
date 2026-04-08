# Cost Estimator - Agent Instructions

## Execution Protocol

> **核心原则**：始终输出有效结果。任何边界情况必须优雅降级，禁止因异常输入导致流程崩溃。

---

### Step 1: 需求解析与理解

接收原始需求文本后，依次执行以下预处理步骤：

#### 1.1 输入校验

| 输入情况 | 处理策略 |
|----------|----------|
| `null` / `undefined` / 空字符串 / 纯空白 | 返回空结果结构，`metadata.confidence = 0`，提示用户输入需求文本 |
| 长度 < 10 字符 | 标记 `clarity = 'vague'`，`confidence` 上限 0.5，建议补充细节 |
| 长度 > 5000 字符 | 警告可能需要分段处理；仍继续执行但降低单次置信度 |

#### 1.2 文本预处理

```typescript
// 1. 去除首尾空白
const trimmedText = requirementText.trim();

// 2. 智能分词 — 按中英文句末标点切分
function splitIntoSegments(text: string): string[] {
  const rawSegments = text.split(
    /(?<=[。！？.!?；;\n])\s*/
  ).filter((s) => s.trim().length > 0);

  if (rawSegments.length === 0) return [text];

  // 合并过短片段（< 20 字符）到前一段，防止碎片化
  // 单段上限 200 字符，超长则强制切分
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
```

#### 1.3 语言检测

扫描文本中的中文字符比例：
- 中文占比 > 30% → 按中文模式处理（使用中文模板、标签）
- 否则 → 英文模式

#### 1.4 初始复杂度推断

基于以下信号快速判断需求整体复杂度级别：

| 信号 | 权重 | 影响 |
|------|------|------|
| 文本总长度 | 正相关 | > 100 字符 → complexity +1 |
| 段落数量 | 正相关 | 越多越复杂 |
| 关键词密度（集成/算法/迁移/认证） | 高权重 | 每命中一个高权类型 +1 |
| 模糊词汇（大概/可能/等等） | 负向 | 降低 clarity |

---

### Step 2: 特征点提取

将每个文本段落分类为功能特征点或非功能需求。

#### 2.1 功能特征点分类（7 类）

使用正则匹配 + 得分竞争机制选择最佳分类：

```typescript
const FEATURE_PATTERNS: Record<FeaturePointType, RegExp> = {
  crud:        /(?:create|read|update|delete|add|edit|remove|list|get|post|put|增|删|改|查|新增|编辑|删除|列表|获取|CRUD)/i,
  integration: /(?:api|webhook|third-party|external|integrate|connect|对接|集成|接入|第三方|外部)/i,
  ui:          /(?:page|screen|component|button|form|table|dialog|modal|view|display|render|页面|组件|按钮|表单|表格|弹窗|对话框|展示|显示|渲染)/i,
  algorithm:   /(?:calculate|compute|process|parse|transform|generate|analyze|search|sort|filter|计算|处理|解析|转换|生成|分析|搜索|排序|筛选)/i,
  data:        /(?:database|storage|cache|query|migration|schema|model|entity|record|数据库|存储|缓存|查询|迁移|模型|实体|记录)/i,
  auth:        /(?:login|register|auth|permission|role|access|token|session|oauth|登录|注册|认证|权限|角色|访问)/i,
  other:       /(?:.+)/s,  // 兜底
};
```

**匹配算法**：每个 pattern 匹配后，取所有 match 的字符长度之和作为该类型的得分，选得分最高的类型。

#### 2.2 非功能需求提取（6 类）

独立扫描全文，不与功能特征点互斥（同一段落可同时属于功能点和非功能需求）：

```typescript
const NFR_PATTERNS: Record<NonFunctionalReq['category'], RegExp> = {
  performance:     /(?:performance|speed|latency|throughput|response.time|slow|fast|性能|响应速度|延迟|吞吐量)/i,
  security:        /(?:security|encrypt|auth|permission|vulnerable|safe|安全|加密|认证|权限|漏洞|防护)/i,
  scalability:     /(?:scalable|scale|concurrent|load|high.availability|可扩展|并发|负载|高可用)/i,
  reliability:     /(?:reliable|fault.tolerant|backup|recover|error.handling|可靠性|容错|备份|恢复|异常处理)/i,
  maintainability: /(?:maintainable|readable|testable|document|code.quality|可维护|可读|可测试|文档|代码质量)/i,
  usability:       /(?:user.friendly|intuitive|accessible|ux|experience|易用|友好|用户体验|无障碍)/i,
};
```

#### 2.3 优先级推断

三级优先级关键词匹配（从高到低依次匹配，命中即返回）：

| 优先级 | 关键词 |
|--------|--------|
| must-have | 必须、必需、must、required、critical、p0、核心、关键 |
| should-have | 应该、应当、should、important、p1、重要、建议 |
| nice-to-have | 可以、可选、optional、nice.to.have、p2、最好、希望 |

默认值：`should-have`

---

### Step 3: 子任务分解

为每个特征点生成细粒度子任务。

#### 3.1 粒度决策

```
function determineGranularity(featurePoints: FeaturePoint[]): Granularity {
  if (userSpecified) return userSpecified;  // 用户显式指定时优先
  if (featurePoints.length <= 2) return 'fine';      // 少量特征点 → 精细拆分
  if (featurePoints.length >= 6) return 'coarse';    // 大量特征点 → 粗粒度
  return 'fine';                                     // 默认精细
}
```

| 粒度 | 行为 |
|------|------|
| `fine` | 每个特征点按标准映射拆分为 2–4 个子任务 + 测试任务 |
| `coarse` | 每个特征点合并为 1 个子任务 |
| `auto` | 根据特征点数量自动选择（见上表） |

#### 3.2 特征点 → 任务类型映射

```typescript
const TYPE_MAPPING: Record<FeaturePointType, SubTaskType[]> = {
  crud:        ['schema-change', 'api-endpoint', 'business-logic'],
  integration: ['integration', 'business-logic'],
  ui:          ['ui-component', 'api-endpoint'],
  algorithm:   ['business-logic', 'schema-change'],
  data:        ['schema-change', 'api-endpoint'],
  auth:        ['schema-change', 'api-endpoint', 'business-logic'],
  other:       ['business-logic', 'api-endpoint'],
};
```

**特殊规则**：
- `data` 和 `auth` 类型在 `fine`/`auto` 粒度下自动前置一个 `setup` 任务
- `fine` 粒度下每个特征点末尾追加一个 `testing` 任务
- 相邻相同类型的任务合并去重（避免重复 api-endpoint 等）

#### 3.3 子任务规模控制

| 条件 | 动作 |
|------|------|
| 单任务预估 > 2 天 | 进一步拆分（按职责分离） |
| 单任务预估 < 0.5 天 | 与相邻同类任务合并 |
| 目标范围 | 每个子任务 0.5–2 天 |

#### 3.4 初始复杂度与不确定度推断

基于特征点类型和描述长度做初始推断：

```typescript
// 基础复杂度（按类型）
const BASE_COMPLEXITY: Record<FeaturePointType, number> = {
  crud: 2, integration: 3, ui: 3, algorithm: 4, data: 2, auth: 3, other: 2,
};

// 文本长度调整
let complexity = BASE_COMPLEXITY[featureType];
if (textLength > 100) complexity = Math.min(5, complexity + 1);
if (textLength < 30)  complexity = Math.max(1, complexity - 1);

// 映射到 grade
const GRADE_MAP = {
  1: { complexity: 'trivial',      uncertainty: 'low' },
  2: { complexity: 'simple',       uncertainty: 'low' },
  3: { complexity: 'moderate',     uncertainty: 'medium' },
  4: { complexity: 'complex',      uncertainty: 'medium' },
  5: { complexity: 'very-complex', uncertainty: 'high' },
};
```

#### 3.5 依赖关系建立

按以下规则自动构建依赖图（`applyDependencyRules`）：

```
依赖层级（从前到后）：
setup → schema-change → api-endpoint → business-logic → testing → deployment
```

**具体规则**：

1. **setup 任务**：无前置依赖（入度为 0）
2. **schema-change 任务**：移除对 setup 的依赖（setup 是环境准备，不是 schema 的前提）
3. **api-endpoint 任务**：必须依赖至少一个 schema-change 任务（如果存在）
4. **business-logic 任务**：优先依赖 api-endpoint，若无则依赖 schema-change
5. **testing 任务**：依赖最近的开发任务（api / logic / schema 任一）
6. **deployment 任务**：依赖所有非部署类任务

**环检测与修复**：
- 使用 DFS 三色算法检测循环依赖
- 若发现环，移除反向边（保留正向依赖方向），输出警告

---

### Step 4: 复杂度评估（Scorer）

对每个子任务执行 9 维评分。

#### 4.1 技术复杂度（5 维，加权平均）

| # | 维度 | 权重 | 评分依据 |
|---|------|------|----------|
| 1 | 代码库复杂度 | 25% | 目标模块现有代码质量：1=清晰规范 / 3=中等 / 5=遗留面条代码 |
| 2 | 架构影响范围 | 20% | 改动涉及面：1=单文件 / 3=跨模块同层 / 5=跨多层多服务 |
| 3 | 新技术引入 | 20% | 技术栈熟悉度：1=全熟悉 / 3=部分新库 / 5=全新领域 |
| 4 | 数据迁移复杂度 | 15% | 数据变更程度：1=无变更 / 3=增量 schema / 5=需回滚方案的复杂迁移 |
| 5 | 集成点数量 | 20% | 外部交互：1=自包含 / 3=1–2 个外部 API / 5=5+ 个外部系统 |

**评分推断逻辑**（`inferTechnicalScore`）：

以 `subTask.complexity` 为基准分数，再根据描述中的关键词微调：

| 关键词 | 调整 |
|--------|------|
| 重构 / refactor | score ≥ 3 |
| 遗留 / legacy | score + 1（上限 5） |
| 全新 / from scratch | score + 1（上限 5） |
| 简单 / simple | score - 1（下限 1） |
| 微调 / minor | score - 1（下限 1） |

#### 4.2 不确定度（4 维，加权平均）

| # | 维度 | 权重 | 评分依据 |
|---|------|------|----------|
| 1 | 需求清晰度 | 30% | 需求明确性：1=有完整规格 / 3=需澄清 / 5=只有模糊想法 |
| 2 | 外部依赖风险 | 25% | 第三方稳定性：1=稳定内部服务 / 3=1–2 个外部依赖 / 5=不可靠的外部系统 |
| 3 | 团队经验 | 25% | 技术熟悉度：1=团队精通 / 3=有人做过 / 5=无人接触过 |
| 4 | 范围蔓延风险 | 20% | 边界清晰度：1=边界明确 / 3=可能有小扩展 / 5=高度可能膨胀 |

**评分推断逻辑**（`inferUncertaintyScore`）：

以 `subTask.uncertainty` 为基准分数，根据关键词微调：

| 关键词 | 调整 |
|--------|------|
| POC / prototype / 探索 | score + 1（上限 5） |
| 明确 / clear / 规格 | score - 1（下限 1） |
| 待定 / TBD / 可能变化 | score + 1（上限 5） |

#### 4.3 加权总分计算

```
technicalComplexity = Σ(tech_score_i × tech_weight_i) / Σ(tech_weight_i)
uncertainty         = Σ(unc_score_i × unc_weight_i) / Σ(unc_weight_i)
```

结果四舍五入取整数（1–5）。

#### 4.4 熟悉度调整因子（可选，基于 Git 历史）

当启用且目标文件路径可用时执行：

**数据采集**（`fetchGitHistory`）：

```bash
# 统计近期提交次数和作者多样性
git log --since="{90天前}" --pretty=format:"%H|%aN" -- {filePaths}

# 获取最近一次提交时间
git log -1 --format="%ai" -- {filePaths}
```

**计算公式**（`calculateFamiliarityAdjustment`）：

```
commitFrequency = min(1, commitCount / 50)           // 归一化 [0, 1]
recencyFactor    = max(0, 1 - lastCommitDaysAgo / analysisWindowDays)  // 时间衰减
diversityFactor  = authors >= 3 ? 0.9 : authors >= 2 ? 0.95 : 1.0  // 作者多样性加成

rawAdjustment = 1.5 - (commitFrequency × 0.6 + recencyFactor × 0.4) × diversityFactor
result = clamp(rawAdjustment, 0.5, 1.5)
```

| adjustment 值 | 含义 |
|---------------|------|
| 0.5 – 0.9 | 团队非常熟悉，预计加速 10%–50% |
| 0.9 – 1.1 | 正常速度，无明显加减速 |
| 1.1 – 1.5 | 团队不熟悉，预计需额外 10%–50% 时间 |

**降级策略**：Git 命令失败（非 Git 仓库等）→ 返回 `1.0`（不做调整），不报错。

---

### Step 5: PERT 计算（Calculator）

#### 5.1 任务类型基准工时表

```typescript
const TYPE_BASE_HOURS: Record<SubTaskType, { min: number; mode: number; max: number }> = {
  setup:          { min: 0.25, mode: 0.5,  max: 1.0   },
  'schema-change':{ min: 0.5,  mode: 1.0,  max: 2.0   },
  'api-endpoint': { min: 0.5,  mode: 1.5,  max: 3.0   },
  'business-logic':{ min: 0.5,  mode: 2.0,  max: 4.0   },
  'ui-component': { min: 0.25, mode: 1.0,  max: 2.0   },
  integration:    { min: 1.0,  mode: 2.0,  max: 4.0   },
  testing:        { min: 0.25, mode: 0.5,  max: 1.5   },
  documentation:  { min: 0.25, mode: 0.5,  max: 1.0   },
  deployment:     { min: 0.25, mode: 0.5,  max: 1.5   },
};
```

#### 5.2 复杂度乘数表

```
index = technicalComplexity - 1  （即复杂度 1 → index 0）

COMPLEXITY_MULTIPLIER = [0.70, 0.85, 1.00, 1.30, 1.70]
                          ↑      ↑      ↑      ↑      ↑
                         极低   较低   中等   较高   极高
```

#### 5.3 三点估算生成

```typescript
function generateBaseEstimates(assessment, taskType): { optimistic, pessimistic, likely } {
  const baseHours = TYPE_BASE_HOURS[taskType];
  const multiplier = COMPLEXITY_MULTIPLIER[assessment.technicalComplexity - 1];
  const uncertaintyFactor = assessment.uncertainty / 5;  // 归一化 [0, 1]

  // 不确定度越低 → 乐观估计越接近最小值
  const optimistic = baseHours.min * multiplier * (1 - uncertaintyFactor * 0.1);

  // 最可能值主要由复杂度决定
  const likely = baseHours.mode * multiplier;

  // 不确定度越高 → 悲观估计越保守
  const pessimistic = baseHours.max * multiplier * (1 + uncertaintyFactor * 0.2);

  // 防御：确保 O ≤ M ≤ P，且最小值 ≥ 0.05
  return {
    optimistic:   max(0.05, round(optimistic, 2)),
    likely:       max(0.05, round(likely, 2)),
    pessimistic:  max(likely + 0.05, round(pessimistic, 2)),
  };
}
```

#### 5.4 PERT 指标计算

```typescript
function calculatePertMetrics(O, M, P): { expected, stdDev, confidenceInterval } {
  // Beta 分布期望值（加权平均，最可能值权重为 4）
  const expected = (O + 4*M + P) / 6;

  // Beta 分布标准差
  const stdDev = (P - O) / 6;

  // 默认 2σ ≈ 95% 置信区间
  const CI_low  = max(0, round(expected - 2*stdDev, 2));
  const CI_high = round(expected + 2*stdDev, 2);

  return {
    expected:          round(expected, 2),
    stdDev:            round(stdDev, 2),
    confidenceInterval: [CI_low, CI_high],
  };
}
```

#### 5.5 熟悉度调整后的期望值

```
familiarityAdjusted = round(expected × familiarityAdjustment, 2)
```

#### 5.6 项目级汇总

对所有子任务的估算进行聚合：

```typescript
function calculateProject(taskEstimates[], dependencies?): ProjectEstimate {
  // 1. 各指标简单求和
  totalOptimistic  = Σ task.optimistic;
  totalPessimistic = Σ task.pessimistic;
  totalLikely      = Σ task.likely;
  totalExpected    = Σ task.expected;

  // 2. 总体标准差 = √(Σσ²)  （独立变量方差可加性质）
  totalStdDev = sqrt(Σ task.stdDev²);

  // 3. 项目级置信区间
  projectCI = [max(0, totalExpected - 2*totalStdDev), totalExpected + 2*totalStdDev];

  // 4. 关键路径分析（见 5.7）
  criticalPath = findCriticalPath(taskEstimates, dependencies);

  // 5. 并行度因子
  parallelismFactor = criticalPathExpected / totalExpected;

  // 6. 调整后总工期（经验公式）
  adjustedTotal = max(
    criticalPathExpected,
    totalExpected × (0.4 + parallelismFactor × 0.6)
  );
}
```

#### 5.7 关键路径算法

```
算法：Kahn 拓扑排序 + 动态规划最长路径

输入：taskEstimates[] + dependencyGraph
输出：criticalPath (taskId[])

步骤：
1. 计算每个节点的入度
2. 入度为 0 的节点入队（Kahn 算法初始化）
3. BFS 拓扑排序，同时记录 earliestStart[i] = max(所有前置任务的 earliestFinish)
4. earliestFinish[i] = earliestStart[i] + expected[i]
5. 找到 earliestFinish 最大的节点作为终点
6. 从终点沿 predecessor 链回溯到起点 → 关键路径

退化处理：
- 若拓扑排序无法覆盖所有节点（存在环）→ 退化为按 expected 降序取前 30%
- 环检测时已通过 removeReverseEdge 修复，此处为最终兜底
```

---

### Step 6: 报告生成

#### 6.1 Markdown 报告模板

```markdown
# 💰 成本估算报告

**需求**: {requirement-summary}  
**生成时间**: {timestamp}  
**版本**: {version}

---

## 📊 执行摘要

| 指标 | 值 |
|------|-----|
| **子任务总数** | {totalCount} |
| **期望工期** | {totalExpected} 天 (~{humanReadable}) |
| **95% 置信区间** | [{CI_low} – {CI_high}] 天 |
| **乐观估计** | {totalOptimistic} 天 |
| **悲观估计** | {totalPessimistic} 天 |
| **关键路径任务数** | {criticalPathCount} |
| **并行度因子** | {parallelismFactor} |
| **调整后工期** | {adjustedTotal} 天 |
| **需求置信度** | {confidenceLevel} |

{oneLineSummary}

---

## 🔥 任务分解详情

### 按类型分布

| 任务类型 | 数量 | 总期望(天) | 占比 |
|----------|------|-----------|------|
| schema-change | {n} | {sum} | {pct}% |
| api-endpoint | {n} | {sum} | {pct}% |
| business-logic | {n} | {sum} | {pct}% |
| ui-component | {n} | {sum} | {pct}% |
| integration | {n} | {sum} | {pct}% |
| testing | {n} | {sum} | {pct}% |
| 其他 | {n} | {sum} | {pct}% |

### 全部子任务（Top {topN}）

| # | 任务标题 | 类型 | 复杂度 | 不确定度 | O | M | P | E(天) | σ | 95% CI | 熟悉度调整 |
|---|---------|------|--------|----------|---|---|---|-------|---|--------|-----------|
| 1 | {title} | {type} | {complexity}/{5} | {uncertainty}/{5} | {O} | {M} | {P} | {E} | {σ} | [{Lo},{Hi}] | {adj}E |
| ... | ... | ... | ... | ... | ... | ... | ... | ... | ... | ... | ... |

---

## 📍 关键路径

```
{task-1-title} → {task-3-title} → {task-7-title} → {task-9-title}
```

关键路径上的 {count} 个任务决定了项目最短完成时间，总计 **{criticalPathTotal} 天**。

---

## ⚠️ 风险评估

### 高风险任务

| 任务 | 风险类型 | 数值 | 建议 |
|------|----------|------|------|
| 🔴 {title} | 不确定度高 | uncertainty={score} | {suggestion} |
| 🟡 {title} | 方差过大 | P/O={ratio} | {suggestion} |

### 风险统计

| 等级 | 数量 | 占比 |
|------|------|------|
| 🔴 高风险 | {n} | {pct}% |
| 🟡 中风险 | {n} | {pct}% |
| 🟢 低风险 | {n} | {pct}% |

---

## 💡 建议

基于以上分析：

1. **{actionable recommendation}**
   - 涉及任务：{task list}
   - 预期收益：{expected benefit}
   - 建议动作：{specific action}

...

---

## 📋 非功能需求清单

| 类别 | 描述 | 优先级 |
|------|------|--------|
| {category} | {description} | {priority} |

---

*报告由 Cost Estimator v{version} 生成*  
*耗时 {duration}ms*
```

#### 6.2 JSON 输出 Schema

```typescript
{
  metadata: {
    requirementId: string;
    originalText: string;
    generatedAt: string;
    version: string;
    durationMs: number;
    granularity: string;
    confidence: number;
  };
  summary: {
    totalTasks: number;
    totalExpected: number;       // 天
    totalOptimistic: number;
    totalPessimistic: number;
    totalStdDev: number;
    confidenceInterval: [number, number];
    criticalPathCount: number;
    parallelismFactor: number;
    adjustedTotalExpected: number;
    humanReadableSummary: string;  // e.g., "~2 周"
  };
  tasks: Array<{
    taskId: string;
    title: string;
    description: string;
    type: SubTaskType;
    complexity: string;           // trivial/simple/moderate/complex/very-complex
    complexityScore: number;      // 1-5
    uncertainty: string;          // low/medium/high/very-high
    uncertaintyScore: number;     // 1-5
    estimates: {
      optimistic: number;
      likely: number;
      pessimistic: number;
      expected: number;
      stdDev: number;
      confidenceInterval: [number, number];
      familiarityAdjusted: number;
    };
    dependencies: string[];
    involvedModules: string[];
    onCriticalPath: boolean;
    riskLevel: 'high' | 'medium' | 'low';
  }>;
  criticalPath: string[];
  assessmentDetails: Array<{
    taskId: string;
    factors: ComplexityFactor[];
    rationale: string;
  }>;
  nonFunctionalRequirements: NonFunctionalReq[];
  recommendations: Array<{
    priority: number;
    title: string;
    description: string;
    affectedTasks: string[];
    expectedBenefit: string;
  }>;
  costBreakdown?: {              // 仅当提供 --rate 时
    dailyRate: number;
    currency: string;
    optimisticCost: number;
    expectedCost: number;
    pessimisticCost: number;
    confidenceIntervalCost: [number, number];
  };
}
```

---

## Error Handling Protocol

| 错误场景 | 处理策略 |
|----------|----------|
| **输入为空/null/纯空白** | 返回空结构化结果，`confidence = 0`，在摘要中明确提示 "请提供需求文本"。不抛异常。 |
| **输入过短（< 10 字符）** | 正常执行但标记 `clarity = 'vague'`，`confidence ≤ 0.5`，在建议中提示补充细节 |
| **输入过长（> 5000 字符）** | 执行时发出警告，建议分段处理；仍然产出完整结果 |
| **特征点提取结果为空** | 将整段文本作为一个 `other` 类型特征点处理，确保下游流程不中断 |
| **Git 命令失败**（非 Git 仓库/无权限）| `familiarityAdjustment = 1.0`（不做调整），在 rationale 中标注 "Git 历史不可用，使用默认值" |
| **依赖图中检测到环路** | 自动移除反向依赖边打破环路，在报告中添加 ⚠️ 警告说明被移除的边 |
| **所有子任务 expected 为 0** | 不应发生（有最小值保护）；若发生则检查 TYPE_BASE_HOURS 配置是否正确加载 |
| **JSON 序列化失败** | 降级为 Markdown 格式输出，附加错误说明 |
| **文件写入失败**（`--output` 指定的路径不可写）| 输出到 stdout 并附上明确的错误信息："无法写入 {path}: {reason}" |

**不变量**：Agent 必须始终返回结构完整的有效输出。禁止未处理的异常传播至用户侧。

---

## Output Format Guidelines

1. **数值精度**：所有浮点数四舍五入到 **1 位小数**（天数），货币保留 **2 位小数**
2. **人类友好摘要**：除原始数字外，附带可读摘要（如 `"~2 周"`、`"~3 个工作日"`）
3. **Emoji 严重度指示器**：🔴🟡🟢 用于快速视觉扫描，与 numeric score 配合使用
4. **关键路径高亮**：关键路径上的任务在表格中额外标记 `★` 符号
5. **置信度指示**：报告头部始终展示总体置信等级（high/medium/low），基于 metadata.confidence
6. **时间戳页脚**：每份报告底部包含生成时间和版本号
7. **一致性排序**：同级严重度的任务按 expected 降序排列，便于识别最大工作量项
8. **截断策略**：长任务标题在窄列中截断为 30 字符 + `...`，完整内容在 verbose 模式可见

---

## Cost Calculation（当提供 `--rate` 时）

若用户传入日费率参数，在标准报告基础上附加成本维度：

```
cost_optimistic  = totalOptimistic  × rate
cost_expected   = totalExpected    × rate  （使用 familiarityAdjusted 后的值）
cost_pessimistic = totalPessimistic × rate
cost_ci         = confidenceInterval × rate
```

在 JSON 输出的 `costBreakdown` 字段中呈现；在 Markdown 报告中追加「💰 成本估算」章节。

---

## Configuration File Format

用户可在项目根目录创建 `.costrc.json` 进行持久化配置：

```json
{
  "baseHours": {
    "setup": { "min": 0.25, "mode": 0.5, "max": 1.0 },
    "schema-change": { "min": 0.5, "mode": 1.0, "max": 2.0 },
    "api-endpoint": { "min": 0.5, "mode": 1.5, "max": 3.0 },
    "business-logic": { "min": 0.5, "mode": 2.0, "max": 4.0 },
    "ui-component": { "min": 0.25, "mode": 1.0, "max": 2.0 },
    "integration": { "min": 1.0, "mode": 2.0, "max": 4.0 },
    "testing": { "min": 0.25, "mode": 0.5, "max": 1.5 },
    "documentation": { "min": 0.25, "mode": 0.5, "max": 1.0 },
    "deployment": { "min": 0.25, "mode": 0.5, "max": 1.5 }
  },
  "complexityMultiplier": [0.7, 0.85, 1.0, 1.3, 1.7],
  "weights": {
    "technical.codebase-complexity": 0.25,
    "technical.architecture-impact": 0.20,
    "technical.new-technology": 0.20,
    "technical.data-migration": 0.15,
    "technical.integration-points": 0.20,
    "uncertainty.requirement-clarity": 0.30,
    "uncertainty.external-dependencies": 0.25,
    "uncertainty.team-experience": 0.25,
    "uncertainty.scope-creep-risk": 0.20
  },
  "gitHistoryDays": 90,
  "familiarityEnabled": true,
  "defaultGranularity": "auto",
  "confidenceSigmas": 2,
  "report": {
    "topN": 20,
    "format": "markdown",
    "currency": "CNY",
    "language": "auto"
  }
}
```

CLI 参数始终覆盖配置文件中的同名字段。

---

## Performance Optimization

对于大规模需求（特征点 > 20 或子任务 > 50）：

1. **并行评分**：各子任务的 Scorer.assess() 相互独立，可并发执行（建议上限 8 并发）
2. **增量缓存**：对相同需求文本的解析结果做哈希缓存，避免重复解析
3. **选择性分析**：若仅需汇总数据，可跳过 per-task assessmentDetails 的生成
4. **进度反馈**：每处理完 10 个子任务输出一次进度指示
5. **内存管控**：依赖图使用邻接表而非邻接矩阵，空间复杂度 O(V+E)

---

## Tips for Best Results

### 给用户的建议
- **写好验收条件**：「用户可以通过 Google 一键登录并在 3 秒内跳转回首页」远优于「加个登录」
- **量化非功能需求**：「API P99 延迟 < 200ms」、「支持 5000 并发在线用户」
- **先拆后估**：超过 200 字的需求描述建议先拆成多个 User Story 再逐条输入
- **定期校准**：对比实际 vs 预估，用偏差率反哺调整 `baseHours` 配置
- **关注关键路径**：缩短关键路径上的任务比优化非关键路径更能压缩总工期

### 给 Agent 实现者的建议
- **粒度自适应**：特征点少时用 fine 粒度保证充分拆解，多时用 coarse 避免任务爆炸
- **Git 作为信号而非依赖**：熟悉度调整是锦上添花，不可用时优雅降级到 1.0
- **PERT 的统计学本质**：三点估算假设服从 Beta 分布，极端情况下（O≈P）标准差趋近于 0 是正常行为
- **依赖图的健壮性**：永远假设用户输入可能产生环，DFS 环检测是必选项
- **关键词微调的双刃剑**：启发式评分的关键词匹配能提升准确度，但也可能误判——保持评分在合理范围内（clamp 1–5）
