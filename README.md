# Engineering Intelligence Suite (EIS)

> 预防 → 规划 → 救火，工程智能闭环

**Engineering Intelligence Suite (EIS)** 是一个零运行时依赖的 TypeScript 工程智能工具集，专注于三个核心场景：**技术债务分析**、**开发成本估算**、**On-Call 故障复盘**。

## ✨ 特性

### 🔍 Tech Debt Analyzer — 技术债务分析器
- 🔄 **圈复杂度检测** — McCabe 算法自动识别高复杂度函数（阈值 >15）
- 🔗 **循环依赖检测** — DFS 三色标记法检测模块间循环引用
- 🗑️ **死代码识别** — 基于 AST 的未调用函数/不可达分支/注释代码检测
- 📊 **ROI 量化排序** — Impact/Cost 模型自动计算修复优先级
- 📝 **多格式报告** — Markdown + JSON 输出，支持 VS Code 可点击链接

### 💰 Cost Estimator — 成本估算器
- 📝 **自然语言解析** — 自动拆解需求为结构化子任务
- 🎯 **多维复杂度评估** — 技术/不确定度/熟悉度三维度打分
- 📐 **PERT 三点估算** — E=(O+4M+P)/6, σ, 95% CI 统计模型
- 🔀 **关键路径分析** — Kahn's Algorithm + DP 识别瓶颈任务
- 📤 **多格式导出** — Markdown / JSON / GitHub Issues 格式

### 🚨 On-Call Assistant — On-Call 智能助手
- 🕵️ **上下文自动收集** — Git 历史 + 部署记录 + 错误日志一键聚合
- 🧠 **根因假设生成** — 8 类故障模式知识库驱动诊断
- 📋 **Postmortem 自动生成** — 5 阶段时间线 + 改进计划 + 经验教训
- 📚 **知识库管理** — TF-IDF 相似检索 + 统计分析 + 维护建议

## 🚀 快速开始

### 环境要求

- **Node.js** >= 18.0.0
- **TypeScript** >= 5.8（开发时）
- **npm** 或 **pnpm** 或 **yarn**

### 安装

```bash
# 克隆项目
git clone <repository-url>
cd engineering-intelligence-suite

# 安装依赖（仅有开发依赖）
npm install

# 构建项目
npm run build
```

> ⚠️ **注意**: 本项目**零运行时依赖**，`dependencies` 为空。所有功能均基于 Node.js 原生 API 实现。

### CLI 使用示例

```bash
# 查看版本
eis --version

# 分析技术债务
eis debt ./my-project

# 成本估算
eis estimate "实现用户认证功能，包括登录、注册和密码重置"

# 生成故障复盘报告
eis postmortem INC-2026-001
```

### 编程式 API 使用示例（TypeScript）

#### Tech Debt 分析完整流程

```typescript
import {
  createComplexityAnalyzer,
  createDependencyAnalyzer,
  createDeadCodeAnalyzer,
  createTechDebtScorer,
  createTechDebtReporter,
} from 'engineering-intelligence-suite';

async function analyzeProject(projectPath: string): Promise<void> {
  // 1. 创建各分析器实例
  const complexityAnalyzer = createComplexityAnalyzer({
    thresholds: { maxCyclomaticComplexity: 15 },
  });
  const dependencyAnalyzer = createDependencyAnalyzer({
    couplingThreshold: 10,
  });
  const deadCodeAnalyzer = createDeadCodeAnalyzer();

  // 2. 并行执行三种分析
  const [complexityResults, dependencyGraph, deadCodeResults] = await Promise.all([
    complexityAnalyzer.analyzeDirectory(projectPath),
    dependencyAnalyzer.analyzeProject(projectPath),
    deadCodeAnalyzer.analyzeDirectory(projectPath),
  ]);

  // 3. 合并所有债务项
  const allDebtItems: DebtItem[] = [
    ...complexityResults.flatMap(r => [...r.functions.flatMap(f => f.debtItems), ...r.fileLevelDebt]),
    ...dependencyAnalyzer.convertToDebtItems(dependencyGraph),
    ...deadCodeResults.flatMap(r => r.totalDebtItems),
  ];

  // 4. ROI 评分与排序
  const scorer = createTechDebtScorer();
  const scoringResult = scorer.score(allDebtItems, { topN: 20 });

  // 5. 生成报告
  const reporter = createTechDebtReporter();
  const markdownReport = reporter.generate(scoringResult, {
    outputFormat: 'markdown',
    includeDetails: true,
  });

  console.log(markdownReport);

  // 保存到文件
  await reporter.saveToFile(scoringResult, './tech-debt-report.md', {
    outputFormat: 'markdown',
  });
}
```

#### Cost Estimation 完整流程

```typescript
import {
  createRequirementParser,
  createComplexityScorer,
  createPertCalculator,
  createCostEstimatorReporter,
  exportAsGitHubIssues,
} from 'engineering-intelligence-suite';

async function estimateRequirement(requirementText: string): Promise<void> {
  // 1. 解析需求 → 子任务拆解
  const parser = createRequirementParser({ defaultGranularity: 'auto' });
  const parsed = parser.parse(requirementText);

  console.log(`识别到 ${parsed.featurePoints.length} 个功能点`);
  console.log(`拆分为 ${parsed.subTasks.length} 个子任务`);

  // 2. 复杂度评估
  const scorer = createComplexityScorer({ familiarityEnabled: true });
  const assessments = parsed.subTasks.map(task =>
    scorer.assess(task, { filePaths: ['./src'] })
  );

  // 3. PERT 三点估算
  const calculator = createPertCalculator();
  const taskEstimates = parsed.subTasks.map((task, i) =>
    calculator.calculate(task, assessments[i]!)
  );

  // 4. 项目级汇总 + 关键路径分析
  const dependencyMap: Record<string, string[]> = {};
  for (const task of parsed.subTasks) {
    dependencyMap[task.id] = task.dependencies;
  }
  const projectEstimate = calculator.calculateProject(taskEstimates, dependencyMap);

  // 5. 生成报告
  const reporter = createCostEstimatorReporter();
  const report = reporter.generate(
    projectEstimate,
    taskEstimates,
    {
      outputFormat: 'markdown',
      includeDetails: true,
      dailyRate: 1500, // 日薪（可选，用于成本换算）
    },
    parsed.subTasks,
  );

  console.log(report);
  await reporter.saveToFile(
    projectEstimate,
    taskEstimates,
    './cost-estimate.md',
    {},
    parsed.subTasks,
  );

  // 6. 导出为 GitHub Issues
  const issues = exportAsGitHubIssues(taskEstimates, {
    prefix: '[EST]',
    includeEstimates: true,
  }, parsed.subTasks);
  console.log(`生成 ${issues.length} 个 GitHub Issue`);
}
```

#### On-Call 故障处理完整流程

```typescript
import {
  createContextCollector,
  createDiagnostician,
  createPostmortemGenerator,
  KnowledgeBase,
} from 'engineering-intelligence-suite';

async function handleIncident(): Promise<void> {
  // 1. 收集故障上下文
  const collector = createContextCollector();
  const context = await collector.collect(
    {
      service: 'payment-api',
      severity: 'critical',
      message: 'Payment timeout during peak hours, error rate > 5%',
      source: 'Prometheus AlertManager',
      timestamp: new Date().toISOString(),
    },
    {
      projectPath: './my-service',
      timeWindowHours: 24,
      logSearchPaths: ['./logs', './var/log'],
      maxLogEntries: 50,
    },
  );

  console.log(context.summary);

  // 2. 根因假设生成
  const diagnostician = createDiagnostician();
  const diagnosticResult = diagnostician.generateHypotheses(context, {
    maxHypotheses: 5,
    minLikelihoodThreshold: 10,
    includeLogCommands: true,
  });

  console.log(`生成 ${diagnosticResult.hypotheses.length} 个根因假设`);
  console.log(`置信度: ${diagnosticResult.meta.confidenceLevel}`);
  console.log(`首选操作: ${diagnosticResult.meta.suggestedFirstAction}`);

  // 3. 生成 Postmortem 报告
  const postmortemGen = createPostmortemGenerator();
  const report = postmortemGen.generate(
    context,
    {
      resolvedAt: new Date().toISOString(),
      rootCause: 'Database connection pool exhausted during traffic spike',
      resolution: 'Increased connection pool size and added circuit breaker pattern',
      resolver: 'oncall-engineer',
      downtimeMinutes: 45,
      severity: 'SEV-1',
      usersAffected: 10000,
    },
    {
      diagnosticResult,
      outputFormat: 'markdown',
    },
  );

  // 渲染 Markdown 报告
  const markdownReport = postmortemGen.renderMarkdown(report);
  console.log(markdownReport);

  // 导入知识库
  const kb = new KnowledgeBase({ autoSave: true });
  kb.importFromPostmortem(report);
}
```

## 📦 模块详情

### 1. Tech Debt Analyzer

技术债务分析器提供从代码扫描到 ROI 排序的完整流水线。

#### API 列表

| 工厂函数 | 返回类型 | 说明 |
|---------|---------|------|
| `createComplexityAnalyzer(options?)` | `ComplexityAnalyzer` | 圈复杂度分析器 |
| `createDependencyAnalyzer(options?)` | `DependencyAnalyzer` | 依赖关系分析器 |
| `createDeadCodeAnalyzer(options?)` | `DeadCodeAnalyzer` | 死代码检测器 |
| `createTechDebtScorer()` | `TechDebtScorer` | ROI 评分引擎 |
| `createTechDebtReporter()` | `TechDebtReporter` | 报告生成器 |

#### ComplexityAnalyzer 配置选项

```typescript
interface ComplexityAnalyzerOptions {
  thresholds?: Partial<{
    maxCyclomaticComplexity: number;  // 默认 15
    maxFunctionLines: number;         // 默认 50
    maxParamCount: number;            // 默认 5
    maxNestingDepth: number;          // 默认 4
    maxFileLines: number;             // 默认 500
    maxExports: number;               // 默认 20
  }>;
}
```

#### DependencyAnalyzer 配置选项

```typescript
interface DependencyAnalyzerOptions {
  maxDepth?: number;              // 扫描深度，默认 Infinity
  couplingThreshold?: number;     // 高耦合阈值，默认 10
  ignorePatterns?: string[];      // 忽略模式
  extensions?: string[];          // 文件扩展名
}
```

#### DeadCodeAnalyzer 配置选项

```typescript
interface DeadCodeOptions {
  excludePatterns?: string[];         // 排除文件模式
  ignorePrefix?: string[];           // 忽略前缀（如 '_', 'on'）
  minCommentedBlockLines?: number;   // 最小注释块行数，默认 5
  checkUnusedVariables?: boolean;     // 检测未使用变量，默认 true
}
```

#### ScoringResult 输出示例片段

```json
{
  "healthScore": 72,
  "summary": {
    "totalDebts": 23,
    "totalImpact": 156.5,
    "estimatedFixTime": 18.5,
    "highestROIItem": {
      "id": "circular-dep-auth-utils",
      "description": "检测到循环依赖: auth.ts → utils.ts → auth.ts",
      "roi": 8.5
    }
  }
}
```

---

### 2. Cost Estimator

成本估算器将自然语言需求转化为结构化的 PERT 估算结果。

#### API 列表

| 工厂函数 / 函数 | 返回类型 | 说明 |
|----------------|---------|------|
| `createRequirementParser(options?)` | `RequirementParser` | 需求解析器 |
| `createComplexityScorer(options?)` | `ComplexityScorer` | 复杂度评分器 |
| `createPertCalculator()` | `PertCalculator` | PERT 计算器 |
| `createCostEstimatorReporter()` | `CostEstimatorReporter` | 报告生成器 |
| `exportAsGitHubIssues(tasks, options?, subTasks?)` | `GitHubIssue[]` | GitHub Issues 导出 |

#### RequirementParser 配置选项

```typescript
interface ParserOptions {
  maxSubTaskSize?: number;     // 最大子任务粒度，默认 2
  minSubTaskSize?: number;     // 最小子任务粒度，默认 0.5
  defaultGranularity?: 'fine' | 'coarse' | 'auto';  // 默认 'auto'
}
```

#### ComplexityScorer 配置选项

```typescript
interface ScorerOptions {
  customWeights?: Record<string, number>;  // 自定义维度权重
  gitHistoryDays?: number;                 // Git 历史窗口，默认 90 天
  familiarityEnabled?: boolean;            // 是否启用熟悉度调整，默认 true
}
```

#### CostReporterOptions 配置选项

```typescript
interface CostReporterOptions {
  requirementSummary?: string;   // 需求摘要
  includeDetails?: boolean;       // 是否包含详情，默认 true
  outputFormat?: 'markdown' | 'json';  // 输出格式
  riskThreshold?: number;         // 风险阈值，默认 3
  currencySymbol?: string;        // 货币符号
  dailyRate?: number;             // 日薪（用于成本换算）
}
```

#### ProjectEstimate 输出示例片段

```json
{
  "totalExpected": 12.5,
  "totalOptimistic": 8.0,
  "totalPessimistic": 18.0,
  "totalStdDev": 1.67,
  "confidenceInterval": [9.16, 15.84],
  "criticalPath": ["task-1", "task-3", "task-7"],
  "parallelismFactor": 0.65,
  "adjustedTotalExpected": 10.75
}
```

---

### 3. On-Call Assistant

On-Call 助手提供从告警响应到知识沉淀的全流程支持。

#### API 列表

| 工厂函数 / 类 | 返回类型 | 说明 |
|-------------|---------|------|
| `createContextCollector()` | `ContextCollector` | 上下文收集器 |
| `createDiagnostician()` | `Diagnostician` | 诊断引擎 |
| `createPostmortemGenerator()` | `PostmortemGenerator` | Postmortem 生成器 |
| `new KnowledgeBase(options?)` | `KnowledgeBase` | 知识库实例 |

#### ContextCollector 配置选项

```typescript
interface CollectOptions {
  projectPath?: string;           // 项目路径，默认 cwd
  timeWindowHours?: number;       // 时间窗口，默认 24h
  logSearchPaths?: string[];      // 日志搜索路径
  maxLogEntries?: number;         // 最大日志条数，默认 50
  includeServiceStatus?: boolean; // 是否包含服务状态
}
```

#### Diagnostician 配置选项

```typescript
interface DiagnoseOptions {
  maxHypotheses?: number;            // 最大假设数，默认 5
  minLikelihoodThreshold?: number;   // 最小似然阈值，默认 10
  includeLogCommands?: boolean;      // 是否包含排查命令，默认 true
  knowledgeBaseId?: string;          // 关联知识库 ID
}
```

#### KnowledgeBase 配置选项

```typescript
interface KnowledgeBaseOptions {
  storagePath?: string;        // 存储路径
  autoSave?: boolean;          // 自动保存，默认 false
  maxEntries?: number;          // 最大条目数，默认 10000
  similarityThreshold?: number; // 相似度阈值，默认 20
}
```

#### 8 类故障模式

| 类别 | 触发关键词示例 | 基础似然性 |
|------|--------------|-----------|
| `code-change` | commit, deployment, regression | 30% |
| `infrastructure` | CPU, memory, timeout, resource | 25% |
| `dependency` | ECONNREFUSED, 502, database, redis | 20% |
| `resource-exhaustion` | pool exhausted, too many connections | 22% |
| `configuration` | config, env, .env, yaml | 18% |
| `traffic-spike` | QPS, throttle, rate limit | 15% |
| `data-issue` | migration, replication lag, corruption | 12% |

#### PostmortemReport 输出示例片段

```json
{
  "reportId": "PM-20260405-XXXX",
  "metadata": {
    "title": "[SEV-1] payment-api - 2026/4/5 故障复盘",
    "service": "payment-api",
    "severity": "SEV-1",
    "duration": "45m"
  },
  "stats": {
    "mttr": 45,
    "mtti": 8,
    "detectionToResolution": 53
  }
}
```

## 🔗 模块间数据流

Tech Debt Analyzer 的输出可以桥接到 Cost Estimator，形成完整的工程管理闭环：

```
┌─────────────────────┐
│  Tech Debt Analyzer │
│                     │
│  DebtItem[] ────────┼──┐
│  (含 file, line,    │  │  将高优先级债务项作为
│   description,      │  │  输入传入 Cost Estimator
│   metrics)          │  │  进行修复成本估算
└─────────────────────┘  │
                         ▼
┌─────────────────────┐
│   Cost Estimator    │
│                     │
│  requirements:      │
│    debtItem[].      │
│    description      │
│    → SubTask[]      │
│    → ProjectEstimate│
└─────────────────────┘
```

**桥接方式示例**:

```typescript
import { createTechDebtScorer, createRequirementParser, createPertCalculator } from 'engineering-intelligence-suite';

// 先进行技术债务分析获取债务列表
const debtItems = await analyzeTechDebt('./project');

// 将 Top N 债务项转为成本估算输入
const scorer = createTechDebtScorer();
const scored = scorer.score(debtItems, { topN: 10 });

const parser = createRequirementParser();
const estimates = [];

for (const item of scored.topN) {
  // 将债务描述作为需求输入
  const parsed = parser.parse(
    `修复技术债务: ${item.description} (位于 ${item.file}:${item.line})`
  );
  estimates.push(...parsed.subTasks);
}

// 获取整体修复成本估算
const calculator = createPertCalculator();
const projectEstimate = calculator.calculateProject(
  estimates.map(est => calculator.calculate(est, scorer.assess({ id: est.id, description: est.description, complexity: est.complexity, uncertainty: est.uncertainty, estimates: { optimistic: 0, pessimistic: 0, likely: 0, expected: 0, stdDev: 0, confidenceInterval: [0, 0] } })))
);
```

## 🛠️ 开发

### 环境要求

- Node.js >= 18.0.0
- npm >= 9.0.0
- TypeScript >= 5.8

### 构建

```bash
npm run build
```

输出目录: `./dist/`

### 测试

```bash
# 运行所有测试
npm test

# 监听模式
npm run test:watch
```

测试框架: [Vitest](https://vitest.dev/)

### Lint

```bash
npm run lint
```

ESLint 配置: `.eslintrc.json`

### 代码格式化

```bash
npm run format
```

格式化工具: [Prettier](https://prettier.io/) (`.prettierrc`)

## 📄 项目结构

```
engineering-intelligence-suite/
├── src/
│   ├── shared/
│   │   └── types.ts              # 全局类型定义
│   ├── tech-debt/
│   │   ├── analyzer/
│   │   │   ├── complexity.ts     # 圈复杂度分析
│   │   │   ├── dependencies.ts   # 循环依赖检测
│   │   │   └── deadcode.ts       # 死代码检测
│   │   ├── scorer.ts             # ROI 评分引擎
│   │   └── reporter.ts           # 报告生成器
│   ├── cost-estimator/
│   │   ├── parser.ts             # 需求解析器
│   │   ├── scorer.ts             # 复杂度评分器
│   │   ├── calculator.ts         # PERT 计算器
│   │   └── reporter.ts           # 报告生成器
│   ├── on-call/
│   │   ├── context-collector.ts  # 上下文收集
│   │   ├── diagnostician.ts      # 根因诊断
│   │   ├── postmortem.ts         # Postmortem 生成
│   │   └── knowledge-base.ts     # 知识库管理
│   ├── index.ts                  # 统一导出入口
│   └── cli.ts                    # CLI 入口
├── package.json
├── tsconfig.json
├── .eslintrc.json
├── .prettierrc
└── .gitignore
```

## 📄 License

[MIT](./LICENSE)
