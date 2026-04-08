# Architecture Design

## 设计理念

### 零依赖原则（Zero Runtime Dependencies）

项目 `package.json` 中 `dependencies` 为空数组，所有功能均基于 **Node.js 原生 API** 实现：
- 文件系统: `node:fs/promises`, `node:fs`
- 路径处理: `node:path`
- 子进程: `node:child_process`（Git 命令执行）
- 加密: `node:crypto`（UUID 生成）
- AST 解析: `typescript`（仅 devDependency，用于死代码检测）

**收益**: 安装体积极小、无供应链攻击风险、版本兼容性无忧。

### 工厂模式（Factory Pattern）

每个模块通过工厂函数创建实例，而非直接 `new` 类或使用单例：

```typescript
// ✅ 工厂模式 — 每次调用创建独立实例，支持自定义配置
const analyzer = createComplexityAnalyzer({ thresholds: { maxCyclomaticComplexity: 20 } });

// ❌ 不采用单例 — 避免全局状态污染和并发问题
```

**设计理由**:
- 不同调用场景可能需要不同配置（如不同阈值、不同粒度）
- 工厂函数天然支持参数校验和默认值合并
- 便于测试时注入 mock 实现

### 单一职责（Single Responsibility）

每个文件只做一件事，文件职责边界清晰：

```
analyzer/complexity.ts   → 只负责圈复杂度计算与检测
analyzer/dependencies.ts → 只负责导入/导出解析 + 循环依赖检测
analyzer/deadcode.ts     → 只负责 AST 级别的死代码识别
scorer.ts                → 只负责 ROI 量化评分
reporter.ts              → 只负责格式化输出
```

### 类型安全（Type Safety）

TypeScript 配置开启全部严格选项：

```jsonc
// tsconfig.json 关键配置
{
  "strict": true,
  "noImplicitAny": true,
  "strictNullChecks": true,
  "noUncheckedIndexedAccess": true,
  "noUnusedLocals": true,
  "noUnusedParameters": true
}
```

代码中**零 `any` 使用**，所有接口显式定义。

## 系统架构图

### 三层架构

```
┌─────────────────────────────────────────────────────────────┐
│                     集成层 (Integration)                      │
│                                                              │
│   ┌──────────┐    ┌──────────┐                               │
│   │  CLI.ts   │    │ index.ts │  ← 统一入口 + 类型重导出      │
│   └────┬─────┘    └────┬────┘                               │
│        └───────────────┼───────────────┐                     │
│                        ▼               ▼                     │
│   ┌────────────┐ ┌────────────┐ ┌────────────┐              │
│   │ Tech Debt  │ │ Cost Est.  │ │ On-Call    │              │
│   │  Module    │ │  Module     │ │  Module    │              │
│   └─────┬──────┘ └─────┬──────┘ └─────┬──────┘              │
└─────────┼──────────────┼──────────────┼──────────────────────┘
          │              │              │
          ▼              ▼              ▼
┌─────────────────────────────────────────────────────────────┐
│                     共享层 (Shared)                           │
│                                                              │
│   ┌──────────────────────────────────────────────┐          │
│   │              types.ts                         │          │
│   │  DebtItem | CostEstimate | PostmortemReport   │          │
│   │  ComplexityMetrics | SubTask | IncidentContext │         │
│   └──────────────────────────────────────────────┘          │
└─────────────────────────────────────────────────────────────┘
```

### Tech Debt 模块内部数据流

```
                    ┌─────────────────┐
                    │  源代码文件      │
                    └────────┬────────┘
                             │
              ┌──────────────┼──────────────┐
              ▼              ▼              ▼
   ┌──────────────┐ ┌──────────────┐ ┌──────────────┐
   │ complexity.ts│ │dependencies.ts│ │ deadcode.ts  │
   │              │ │              │ │              │
   │ 圈复杂度检测  │ │ 导入/导出解析 │ │ 死代码检测    │
   │ 函数行数     │ │ 循环依赖检测 │ │ 未调用函数    │
   │ 参数数量     │ │ 高耦合模块   │ │ 不可达分支    │
   │ 嵌套深度     │ │ 死导入检测   │ │ 注释代码块   │
   └──────┬───────┘ └──────┬───────┘ └──────┬───────┘
          │                │                │
          └────────────────┼────────────────┘
                           ▼
                  ┌─────────────────┐
                  │    scorer.ts     │
                  │                  │
                  │ Impact 计算      │
                  │ Cost 估算        │
                  │ ROI 排序         │
                  │ Health Score     │
                  └────────┬─────────┘
                           ▼
                  ┌─────────────────┐
                  │   reporter.ts    │
                  │                  │
                  │ Markdown 渲染     │
                  │ JSON 序列化      │
                  │ VS Code 链接     │
                  └─────────────────┘
```

### Cost Estimator 模块内部数据流

```
  自然语言需求文本
         │
         ▼
┌─────────────────┐
│   parser.ts     │  ← 正则匹配 + 启发式规则
│                 │
│ 功能点提取      │
│ 子任务拆解      │
│ 依赖图构建      │
│ 元数据评估      │
└────────┬────────┘
         │ ParsedRequirement.subTasks[]
         ▼
┌─────────────────┐
│   scorer.ts     │  ← 多维度加权评分
│                 │
│ 技术复杂度 (5D) │
│ 不确定度 (4D)   │
│ 熟悉度调整      │  ← Git 历史分析
└────────┬────────┘
         │ ComplexityAssessment[]
         ▼
┌─────────────────┐
│ calculator.ts   │  ← PERT 统计模型
│                 │
│ 三点估算生成    │
│ 置信区间计算    │
│ 关键路径分析    │  ← Kahn's Algorithm + DP
│ 并行度因子      │
└────────┬────────┘
         │ ProjectEstimate
         ▼
┌─────────────────┐
│   reporter.ts   │
│                 │
│ Markdown/JSON   │
│ GitHub Issues   │
│ 风险评估        │
└─────────────────┘
```

### On-Call 模块内部数据流

```
   AlertInfo 告警对象
         │
         ▼
┌─────────────────────┐
│ context-collector.ts│
│                     │
│ Git 历史收集        │ ← git log 命令
│ 部署记录推断        │ ← git describe / tag
│ 错误日志搜索        │ ← 文件系统扫描
│ 服务状态检查        │
│ 摘要生成            │
└──────────┬──────────┘
           │ IncidentContext
           ├──────────────────┐
           ▼                  ▼
┌──────────────────┐  ┌──────────────────┐
│ diagnostician.ts  │  │ postmortem.ts     │
│                   │  │                   │
│ 8 类故障模式匹配   │  │ 5 阶段时间线生成   │
│ 似然性加权排序     │  │ 根因分析构建       │
│ 排查步骤生成       │  │ 影响评估           │
│ 日志命令推荐       │  │ 改进措施生成       │
│ 置信度评估         │  │ 经验教训提取       │
└─────────┬─────────┘  └─────────┬─────────┘
          │                      │
          │ DiagnosticResult     │ PostmortemReport
          │                      │
          └──────────┬───────────┘
                     ▼
          ┌──────────────────┐
          │ knowledge-base.ts │
          │                   │
          │ Postmortem 导入   │
          │ TF-IDF 向量化     │
          │ 相似检索          │
          │ 统计分析          │
          │ 维护建议生成      │
          │ JSON 持久化       │
          └──────────────────┘
```

## 模块架构

### 共享层 (`src/shared/types.ts`)

全局类型定义中心，所有跨模块共享的类型在此声明：

| 核心类型 | 用途 |
|---------|------|
| `DebtItem` | 技术债务项（含位置、描述、严重度、指标） |
| `ComplexityMetrics` | 复杂度指标（圈复杂度、行数、参数数、嵌套深度） |
| `DebtScore` | 评分结果（Impact、Cost、ROI、Priority） |
| `SubTask` | 成本估算子任务 |
| `CostEstimate` | PERT 估算结果（O/M/P/E/σ/CI） |
| `IncidentContext` | 故障上下文（告警 + Git + 日志 + 服务状态） |
| `PostmortemReport` | 复盘报告完整结构 |
| `KnowledgeBaseEntry` | 知识库条目 |

---

### Tech Debt 模块 (`src/tech-debt/`)

#### `analyzer/complexity.ts` — 圈复杂度分析器

**职责**: 扫描源代码文件，检测函数级和文件级的复杂度指标。

**核心算法 — McCabe 圈复杂度**:

```typescript
function calculateCyclomaticComplexity(lines: string[], startIdx: number, endIdx: number): number {
  let complexity = 1; // 基础复杂度为 1
  const branchPatterns = [
    /\bif\b/g, /\belse\s+if\b/g, /\bfor\b/g, /\bwhile\b/g,
    /\bcase\b/g, /\bcatch\b/g, /\?\s*[^?:]/g, /&&/g, /\|\|/g,
  ];
  for (const pattern of branchPatterns) {
    const matches = combined.match(pattern);
    if (matches) complexity += matches.length;
  }
  return complexity;
}
```

**关键实现细节**:
- 函数检测支持 4 种模式：`function` 声明、箭头赋值、方法定义、简写方法
- 大括号匹配算法处理字符串中的 `{}` 和转义字符
- 参数计数器正确处理泛型、默认值、解构等复杂签名

**输出结构**:

```typescript
interface ComplexityResult {
  filePath: string;
  totalLines: number;
  functions: FunctionMetrics[];  // 每个函数的详细指标 + debtItems
  fileLevelDebt: DebtItem[];    // 文件级问题（过长/过多导出）
}
```

---

#### `analyzer/dependencies.ts` — 依赖关系分析器

**职责**: 解析 ES Module / CommonJS / Dynamic Import 的导入导出关系，检测循环依赖和高耦合模块。

**核心组件**:

1. **ImportParser** — 三种导入语法解析:
   - ES Module: `import { x } from 'y'` / `import type { T } from 'z'`
   - CommonJS: `const { x } = require('y')`
   - Dynamic: `import('module')`

2. **ExportParser** — 五种导出语法解析:
   - Default export / Named export / Destructured export
   - Re-export from / Re-export all

3. **CircularDependencyDetector** — DFS 三色标记法:
   ```
   COLOR_WHITE (0) = 未访问
   COLOR_GRAY  (1) = 正在访问（在当前递归栈中）
   COLOR_BLACK (2) = 已完成访问
   
   发现 GRAY 节点 → 存在回边 → 循环依赖
   ```

4. **CouplingCalculator** — 耦合度指标:
   ```
   Fan-In: 被多少其他文件导入
   Fan-Out: 导入了多少其他文件
   Instability = Fan-Out / (Fan-In + Fan-Out)
   ```

5. **DeadImportDetector** — 未使用导入检测:
   - 排除 type-only 导入
   - 识别已知副作用导入（polyfill 等）

**输出结构**:

```typescript
interface DependencyGraph {
  nodes: DepNode[];
  edges: DepEdge[];
  circularDependencies: CircularDependency[];
  highCouplingModules: HighCouplingModule[];
}
```

---

#### `analyzer/deadcode.ts` — 死代码分析器

**职责**: 基于 TypeScript Compiler API 进行 AST 级别的死代码检测。

**检测能力**:

| 检测类别 | 实现方式 | 示例 |
|---------|---------|------|
| 未调用函数 | 引用收集 + 定义比对 | 定义了但从未调用的 private 方法 |
| 不可达分支 | AST 遍历 + 控制流分析 | `if (false)` 后的代码块 |
| 未使用变量 | 读写追踪 | 声明后从未 read 的变量 |
| 注释代码块 | 关键词密度检测 | 连续 5+ 行注释且含代码特征词 |

**技术要点**:
- 使用 `ts.createSourceFile()` 构建 AST（无需 tsconfig，零配置）
- 变量读写追踪区分 binary expression 左右位置（左=write, right=read）
- 注释代码检测通过代码关键词密度判断（>60% 视为疑似代码）

---

#### `scorer.ts` — ROI 评分引擎

**职责**: 对所有债务项进行量化评分并按 ROI 排序。

**核心公式**:

```
Impact = files_affected × freq_weight × failure_correlation_weight

其中:
- files_affected: 循环依赖影响多文件计为 2，单文件计为 1
- freq_weight: 近30天修改 = 2.0, 近90天 = 1.5, 更早 = 1.0
- failure_correlation: dependency/deadcode = 2.0, complexity = 1.5


```

Cost = base_cost × complexity_multiplier × risk_multiplier

其中:
- base_cost: 基于 LOC 的阶梯工时（<20行=0.5天, >500行=10天）
- complexity_multiplier: CC>25=2.0, CC>15=1.5, 否则=1.0
- risk_multiplier: 核心模块=1.5, 循环依赖=1.3

ROI = Impact / Cost（带除零保护，Infinity 排到末尾）
```

**排序规则**: ROI 降序 → Impact 降序 → Cost 升序

**健康评分**: `healthScore = max(0, min(100, 100 - Σ(penalty)))`

| 严重度 | 惩罚分 |
|-------|--------|
| critical | -5 |
| high | -3 |
| medium | -1 |
| low | -0.5 |

---

#### `reporter.ts` — 报告生成器

**职责**: 将 ScoringResult 格式化为可读报告。

**核心特性**:
- VS Code 可点击链接: `[file.ts](file:///absolute/path/to/file.ts#L42)`
- 健康度可视化: ASCII 进度条 `████████░░░░░░░░░ (50%)`
- 自动改进建议: 基于数据特征生成优先级建议
- 双格式输出: Markdown（人类可读）+ JSON（机器可处理）

---

### Cost Estimator 模块 (`src/cost-estimator/`)

#### `parser.ts` — 需求解析器

**职责**: 将自然语言需求文本拆解为结构化的功能点和子任务。

**解析流程**:

```
自然语言文本
    ↓ splitIntoSegments()  // 按句子分割
    ↓ detectFeatureType()  // 正则匹配 7 种功能类型
    ↓ decomposeFeatureToPoint()  // 映射为子任务类型
    ↓ applyDependencyRules()  // 应用领域规则建立依赖
    ↓ buildDependencyGraph()  // 拓扑排序验证 DAG
    ↓ assessMetadata()  // 评估清晰度和置信度
```

**7 种功能点类型映射**:

| 类型 | 触发关键词 | 默认子任务类型 |
|-----|-----------|--------------|
| crud | create/read/update/delete/增删改查 | schema-change → api-endpoint → business-logic |
| integration | api/webhook/对接/集成/第三方 | integration → business-logic |
| ui | page/component/button/页面/组件 | ui-component → api-endpoint |
| algorithm | calculate/process/计算/解析 | business-logic → schema-change |
| data | database/storage/cache/数据库 | schema-change → api-endpoint |
| auth | login/auth/permission/登录/认证 | schema-change → api-endpoint → business-logic |
| other | （兜底） | business-logic → api-endpoint |

**依赖规则引擎** (`applyDependencyRules`):
- schema 任务不依赖 setup 任务
- api 任务自动依赖同 feature 的 schema 任务
- logic 任务优先依赖 api，其次依赖 schema
- test 任务依赖最近的开发任务
- deploy 任务依赖所有非部署任务

---

#### `scorer.ts` — 复杂度评分器

**职责**: 从三个维度对子任务进行复杂度评估。

**评估维度**:

**技术复杂度 (5 维)**:

| 维度 | 权重 | 说明 |
|-----|------|------|
| codebase-complexity | 0.25 | 目标模块现有代码质量 |
| architecture-impact | 0.20 | 改动影响范围 |
| new-technology | 0.20 | 是否引入新技术栈 |
| data-migration | 0.15 | 是否涉及数据迁移 |
| integration-points | 0.20 | 外部系统集成点数量 |

**不确定度 (4 维)**:

| 维度 | 权重 | 说明 |
|-----|------|------|
| requirement-clarity | 0.30 | 需求文档明确程度 |
| external-dependencies | 0.25 | 外部依赖稳定性 |
| team-experience | 0.25 | 团队技术栈熟悉度 |
| scope-creep-risk | 0.20 | 需求边界清晰度 |

**熟悉度调整因子** (基于 Git 历史):

```typescript
adjustment = 1.5 - (commitFrequency × 0.6 + recencyFactor × 0.4) × diversityFactor
// 结果范围: [0.5, 1.5]
// 0.5 = 非常熟悉（加速 50%）
// 1.5 = 完全不熟悉（减速 50%）
```

---

#### `calculator.ts` — PERT 计算器

**职责**: 基于复杂度评估结果生成统计意义上的工时估算。

**PERT 公式体系**:

```
Expected (E) = (Optimistic + 4 × Likely + Pessimistic) / 6
StdDev (σ)   = (Pessimistic - Optimistic) / 6
95% CI       = [E - 2σ, E + 2σ]
```

**任务类型基础工时表** (单位: 天):

| 类型 | O (乐观) | M (最可能) | P (悲观) |
|-----|----------|-----------|----------|
| setup | 0.25 | 0.5 | 1.0 |
| schema-change | 0.5 | 1.0 | 2.0 |
| api-endpoint | 0.5 | 1.5 | 3.0 |
| business-logic | 0.5 | 2.0 | 4.0 |
| ui-component | 0.25 | 1.0 | 2.0 |
| integration | 1.0 | 2.0 | 4.0 |
| testing | 0.25 | 0.5 | 1.5 |
| documentation | 0.25 | 0.5 | 1.0 |
| deployment | 0.25 | 0.5 | 1.5 |

**复杂度乘数**: `[0.7, 0.85, 1.0, 1.3, 1.7]` (index = score - 1)

**关键路径算法** (Kahn's Algorithm + 动态规划):

```typescript
// 1. 拓扑排序获取执行顺序
// 2. DP 计算每个任务的最早开始时间
earliestStart[task] = max(predecessors' earliestFinish)
earliestFinish[task] = earliestStart[task] + expected[task]

// 3. 回溯找到最长路径（关键路径）
criticalPath = 回溯(终点 → 起点)
```

**并行度因子**:

```
parallelismFactor = Σ(criticalPath上的expected) / Σ(所有任务的expected)
// 越接近 0 表示并行潜力越大
```

---

#### `reporter.ts` — 成本报告生成器

**职责**: 生成包含风险评估的详细成本报告。

**额外能力**:
- **风险评估**: 基于变异系数 (CV = σ/E) 和关键路径风险综合判定
- **GitHub Issues 导出**: 自动添加 size/complexity label，嵌入 PERT 数据
- **依赖可视化**: 文本形式的树状依赖图
- **货币换算**: 支持 dailyRate 参数自动计算成本

---

### On-Call 模块 (`src/on-call/`)

#### `context-collector.ts` — 上下文收集器

**职责**: 从多个数据源自动聚合故障相关上下文信息。

**数据源与采集方式**:

| 数据源 | 采集方式 | 时间窗口 |
|-------|---------|---------|
| Git 提交历史 | `git log --since="24h ago" --name-only` | 可配置（默认 24h）|
| 部署记录 | `git describe --tags` + `git log --grep="deploy"` | 最近一次 |
| 错误日志 | 文件系统递归扫描 + 关键词匹配 | 可配置路径 |
| 服务状态 | 占位实现（可扩展） | 实时 |

**日志搜索策略**:
1. 从告警消息中提取关键词（中文分词 + 预设 ERROR_KEYWORDS 列表）
2. 递归扫描指定目录下的 `.log/.txt/.out/.err` 文件
3. 逐行匹配关键词，保留前后 2 行上下文
4. 推断日志级别 (error/warn/info)

---

#### `diagnostician.ts` — 诊断引擎

**职责**: 基于故障模式知识库生成根因假设列表。

**8 类故障模式知识库**:

每个模式包含:
- `triggers`: 触发关键词列表（用于匹配告警上下文）
- `hypothesisTemplate`: 假设模板（含变量占位符）
- `baseLikelihood`: 基础似然性分数
- `verificationSteps`: 结构化排查步骤（含预期结果和命令）
- `logCommands`: 平台特定的排查命令（Linux/K8s/CloudWatch）

**假设评分算法**:

```
adjustedLikelihood = baseLikelihood
  + contextBoost (关键词匹配数 × 5, 上限 20)
  + severityBoost (critical=10, warning=5, info=0)
  + recencyBoost (有近期代码变更且类别为 code-change 时 +10)

最终 clamp 到 [5, 95]
```

**置信度评估**:

```
high:   topLikelihood >= 60 && avgLikelihood >= 40
medium: topLikelihood >= 40 && avgLikelihood >= 25
low:    其他情况
```

---

#### `postmortem.ts` — Postmortem 生成器

**职责**: 将故障上下文和解决信息转化为标准的 Postmortem 报告。

**5 阶段时间线**:

| 阶段 | 图标 | 说明 |
|-----|------|------|
| detection | 🔴 | 告警触发 |
| response | 🟡 | On-Call 开始响应 |
| investigation | 🔵 | Git/日志/诊断分析 |
| mitigation | 🟣 | 实施修复方案 |
| resolution | 🟢 | 服务恢复正常 |

**改进措施生成逻辑** (基于数据的启发式规则):
- 无错误日志 → 建议完善日志采集
- 单次部署提交过多 → 建议加强变更审核
- MTTR > 30min → 建议建设自动化回滚工具
- 诊断置信度低 → 建议建立故障案例库
- Critical + 长停机 → 建议评估容错降级能力

**统计指标**:
- **MTTR** (Mean Time To Recovery): 总停机时间
- **MTTI** (Mean Time To Identify): 从告警到开始排查的时间
- **Detection→Resolution**: 总耗时

---

#### `knowledge-base.ts` — 知识库管理

**职责**: 故障案例的存储、检索、分析和持久化。

**核心能力**:

| 能力 | 实现方式 |
|-----|---------|
| CRUD 操作 | 内存 Map + 自动 ID/时间戳 |
| 全文搜索 | 多字段关键词匹配 + 时间衰减加权 |
| 相似检索 | TF-IDF 向量化 + 余弦相似度 |
| 统计分析 | 按类别/环境/严重度/月份分组聚合 |
| 维护建议 | 基于统计数据的高频/异常模式检测 |
| 持久化 | JSON 文件读写 + 合并导入 |
| Postmortem 导入 | 自动映射字段（时间线→症状、改进→行动项）|

**TF-IDF 向量化流程**:

```
1. fit(): 构建词汇表 + 计算 IDF 值
   IDF(term) = log(documentCount / (documentFrequency + 1)) + 1

2. transform(): 将文档转换为 TF-IDF 向量
   TF-IDF(term) = (termCount / docLength) × IDF(term)

3. 余弦相似度: cos_sim(A, B) = (A · B) / (||A|| × ||B||)
```

**时间衰减函数**:

```
weight(base, timestamp):
  monthsDiff = (now - timestamp) / 30 days
  if monthsDiff > 6: return base × 0.3
  else: return base × (1 - monthsDiff/6 × 0.7)
```

---

### 集成层 (`src/index.ts` + `src/cli.ts`)

#### `index.ts` — 统一导出入口

当前导出的高层 API（注意：目前抛出 "Not implemented yet" 异常，待各模块集成完成）:

```typescript
export function getVersion(): string;                              // 返回版本号
export async function analyzeTechDebt(projectPath: string): Promise<DebtItem[]>;  // 技术债务分析
export async function estimateCosts(requirements: string[]): Promise<CostEstimate>;  // 成本估算
export async function generatePostmortem(incidentId: string): Promise<PostmortemReport>;  // Postmortem 生成
```

同时重导出所有共享类型和各模块工厂函数，支持细粒度使用。

#### `cli.ts` — 命令行入口

```
Usage: eis <command> [options]

Commands:
  debt <path>              分析技术债务
  estimate <requirements>  成本估算
  postmortem <incident-id>  生成故障复盘报告

Options:
  -h, --help               显示帮助
  -v, --version            显示版本号
```

## 关键算法

### 1. 圈复杂度计算（McCabe Algorithm）

基于分支语句计数的简化实现，无需完整 AST：

```typescript
// 基础复杂度 = 1（一条直线路径）
// 每个分支点 +1
const branchPatterns = [
  /\bif\b/g, /\belse\s+if\b/g, /\bfor\b/g, /\bwhile\b/g,
  /\bcase\b/g, /\bcatch\b/g, /\?\s*[^?:]/g, /&&/g, /\|\|/g,
];
```

**精度取舍**: 不处理短路求值的 `&&`/`||` 内部嵌套，但对工程实践足够准确。

### 2. DFS 循环依赖检测（三色标记法）

经典图论算法，时间复杂度 O(V+E):

```typescript
const COLOR_WHITE = 0; // 未访问
const COLOR_GRAY  = 1; // 在递归栈中
const COLOR_BLACK = 2; // 已完成

dfs(node):
  mark GRAY
  for each neighbor:
    if neighbor is GRAY → 发现回边 → 循环依赖！
    if neighbor is WHITE → dfs(neighbor)
  mark BLACK
```

**去重优化**: 通过排序节点列表生成唯一签名，避免同一环被多次报告。

### 3. ROI 量化模型

三步计算链:

```
Step 1: Impact = f(文件影响数, 修改频率, 故障关联权重)
Step 2: Cost  = g(代码行数, 圈复杂度, 是否核心模块, 是否循环依赖)
Step 3: ROI   = Impact / Cost
```

**设计考量**: Impact 侧重"不改会怎样"，Cost 侧重"改需要多久"，ROI 直接指导优先级排序。

### 4. PERT 三点估算公式

源自项目管理领域的 Beta 分布近似:

```
E = (O + 4M + P) / 6    ← 期望值（加权平均，M 权重最高）
σ = (P - O) / 6          ← 标准差（反映不确定性）
CI = [E - 2σ, E + 2σ]    ← 95% 置信区间
```

**为什么选 PERT 而非简单平均**: PERT 的 4-1-1 权重分配反映了"最可能值通常比极端值更可靠"的经验法则，且提供了不确定性度量 (σ)，可用于风险管理。

### 5. Kahn 关键路径算法

用于确定项目的最短完成时间:

```
1. 拓扑排序确定合法执行顺序
2. 动态规划计算每个任务的最早开始/结束时间
3. 取 earliestFinish 最大的任务作为终点
4. 从终点回溯 predecessor 链得到关键路径
```

**为什么不用纯贪心**: 关键路径上的任务是串行瓶颈，必须优先保障资源；非关键路径任务可并行或延后。

### 6. TF-IDF 向量相似度匹配

用于知识库的智能检索:

```
TF(term, doc) = term在doc中出现次数 / doc总词数
IDF(term) = log(总文档数 / 包含term的文档数 + 1) + 1
TF-IDF = TF × IDF

similarity(docA, docB) = cos(angle between TF-IDF vectors)
```

**为什么选 TF-IDF 而非 BM25**: TF-IDF 实现简单且足够应对中小规模知识库（<10000 条）；BM25 更适合大规模全文检索场景。

## 数据流协议

### Tech Debt → Cost Estimator 桥接

Tech Debt Analyzer 输出的 `DebtItem[]` 可以作为 Cost Estimator 的输入，形成"**发现问题 → 估算修复成本**"的闭环。

**桥接协议**:

```typescript
interface DebtToCostBridge {
  sourceItems: ScoredDebtItem[];  // 来自 scorer.score() 的 topN 结果
  
  transformRule: (item: ScoredDebtItem) => string;
  // 将 DebtItem 转为自然语言需求文本
  // 示例: `修复技术债务: ${item.description} (位于 ${item.file}:${item.line})`
  
  output: ProjectEstimate;
  // 包含 totalExpected, criticalPath, confidenceInterval 等
}
```

**桥接示例**（见 README.md 模块间数据流章节）:

```typescript
// 1. Tech Debt 分析得到 scored.topN[]
// 2. 将每项 description 包装为需求文本传入 parser.parse()
// 3. 经过 scorer.assess() → calculator.calculate() 得到估算
// 4. 最终得到整体修复成本和关键路径
```

**数据映射关系**:

| Tech Debt 字段 | Cost Estimator 用途 |
|---------------|-------------------|
| `description` | 作为 `parser.parse()` 的输入文本 |
| `metrics.cyclomatic` | 影响 `scorer.assess()` 的技术复杂度分数 |
| `metrics.linesOfCode` | 影响 `calculator.calculate()` 的基础工时 |
| `severity` | 可映射为任务的 uncertainty 等级 |
| `file` | 作为 `AssessmentContext.filePaths` 用于 Git 熟悉度分析 |

### On-Call → KnowledgeBase 桥接

Postmortem 报告可以自动导入知识库，形成经验沉淀闭环：

```typescript
kb.importFromPostmortem(postmortemReport);
```

**自动映射规则**:

| Postmortem 字段 | KnowledgeBase 字段 |
|-----------------|-------------------|
| timeline (alert/error entries) | symptoms.alerts / symptoms.errors |
| rootCause.primaryCause | diagnosis.rootCause |
| rootCause.category | diagnosis.category (枚举映射) |
| timeline (key events) | diagnosis.hypothesisPath |
| lessonsLearned | diagnosis.resolution |
| improvements (by priority) | improvements.immediate / shortTerm / longTerm |
| impact.servicesAffected | incident.service |
| impact.downtimeMinutes | incident.duration |
| impact.downtimeMinutes | incident.severity (推断) |

## 设计决策记录 (ADR)

### ADR-001: 为什么选择纯静态分析而非 AST 库？

**决策**: 对于 complexity 和 dependencies 分析，使用正则表达式和字符串处理；仅 deadcode 分析使用 TypeScript Compiler API。

**理由**:
1. **零依赖目标**: 完全基于 AST 库会增加运行时依赖（如 `recast`, `babel`）
2. **性能考虑**: 正则扫描比 AST 解析快 10-100 倍，适合大型代码库
3. **够用即可**: 对于圈复杂度、导入检测等场景，正则精度已满足工程需求
4. **渐进增强**: deadcode 检测确实需要 AST（区分声明和使用），因此单独引入 `typescript`（devDependency）

**例外**: `deadcode.ts` 使用 `ts.createSourceFile()` 是因为变量引用追踪无法通过正则可靠实现。

---

### ADR-002: 为什么选择工厂模式而非单例？

**决策**: 所有模块通过 `createXxx(options?)` 工厂函数创建实例。

**备选方案**:
- **单例模式**: 全局唯一实例，通过 `getInstance()` 获取
- **直接 new**: 用户自行 `new ClassName(options)`

**选择工厂的理由**:
1. **配置隔离**: 每次调用可传入不同配置，互不干扰
2. **参数校验集中点**: 工厂函数内统一校验，避免构造函数抛出异常
3. **默认值合并**: 工厂函数优雅处理 partial options
4. **未来扩展性**: 可在不破坏 API 的前提下切换实现类（如增加缓存层）

```typescript
// 工厂模式支持灵活配置
const strictAnalyzer = createComplexityAnalyzer({ thresholds: { maxCyclomaticComplexity: 10 } });
const lenientAnalyzer = createComplexityAnalyzer({ thresholds: { maxCyclomaticComplexity: 25 } });
```

---

### ADR-003: 为什么 ESM 而非 CommonJS?

**决策**: 使用 ES Modules (`"type": "module"` in package.json)。

**理由**:
1. **标准趋势**: Node.js 官方推荐 ESM 为主流模块系统
2. **Tree-shaking 友好**: 打包工具可消除未使用的导出
3. **Top-level await**: 支持模块顶层异步操作（虽然本项目未使用）
4. **静态分析友好**: 导入/导出在编译期确定，便于 IDE 优化

**TypeScript 配置配合**:
```jsonc
{
  "compilerOptions": {
    "module": "ESNext",        // 编译为原生 ESM import/export
    "moduleResolution": "bundler" // 兼容打包器和 Node.js ESM
  }
}
```

**注意事项**: 所有导入必须带 `.js` 后缀（Node.js ESM 要求），即使源文件是 `.ts`:
```typescript
import { DebtItem } from './shared/types.js';  // ✅ 正确
import { DebtItem } from './shared/types';     // ❌ 运行时会报错
```

---

### ADR-004: 为什么 On-Call 模块使用 class 而非工厂函数？

**决策**: `KnowledgeBase` 使用 `class` + `new`，其余 On-Call 组件仍用工厂函数。

**理由**:
1. **KnowledgeBase 有状态**: 维护内存中的 entries Map、vectorizer 等实例状态
2. **生命周期管理**: 需要 `clear()`, `size` getter 等实例操作
3. **符合直觉**: 知识库本身就是"一个对象"的概念模型
4. **一致性**: 与 TypeScript Compiler API 的使用风格一致（`ts.createSourceFile()` 也是工厂，但 `SourceFile` 是实例）

**其他组件保持工厂的原因**: ContextCollector、Diagnostician、PostmortemGenerator 都是无状态的纯函数封装，工厂模式更轻量。

---

## 目录结构

```
engineering-intelligence-suite/
│
├── src/                          # 源代码根目录
│   ├── shared/
│   │   └── types.ts              # 全局类型定义（133 行）
│   │
│   ├── tech-debt/                # 技术债务分析模块
│   │   ├── analyzer/
│   │   │   ├── complexity.ts     # 圈复杂度分析器（342 行）
│   │   │   ├── dependencies.ts   # 依赖关系分析器（875 行）
│   │   │   └── deadcode.ts       # 死代码分析器（809 行）
│   │   ├── scorer.ts             # ROI 评分引擎（360 行）
│   │   └── reporter.ts           # 报告生成器（494 行）
│   │
│   ├── cost-estimator/           # 成本估算模块
│   │   ├── parser.ts             # 需求解析器（664 行）
│   │   ├── scorer.ts             # 复杂度评分器（382 行）
│   │   ├── calculator.ts         # PERT 计算器（425 行）
│   │   └── reporter.ts           # 报告生成器（801 行）
│   │
│   ├── on-call/                  # On-Call 助手模块
│   │   ├── context-collector.ts  # 上下文收集器（532 行）
│   │   ├── diagnostician.ts      # 诊断引擎（762 行）
│   │   ├── postmortem.ts         # Postmortem 生成器（798 行）
│   │   └── knowledge-base.ts     # 知识库管理（1221 行）
│   │
│   ├── index.ts                  # 统一导出入口（21 行）
│   └── cli.ts                    # CLI 入口（92 行）
│
├── cost-estimator/               # Cost Estimator 模块文档
│   ├── SKILL.md                  # Skill 定义
│   └── instructions.md           # 详细指令说明
│
├── on-call/                     # On-Call 模块文档
│   ├── SKILL.md
│   └── instructions.md
│
├── tech-debt/                   # Tech Debt 模块文档
│   ├── SKILL.md
│   └── instructions.md
│
├── package.json                  # 项目配置（零运行时依赖）
├── tsconfig.json                 # TypeScript 严格配置
├── .eslintrc.json               # ESLint 配置
├── .prettierrc                  # Prettier 配置
├── .gitignore                   # Git 忽略规则
│
└── [README.md]                  # 项目主文档
    [ARCHITECTURE.md]             # 本文档
```

**代码量统计** (不含空行和注释):

| 模块 | 文件数 | 大约行数 | 职责 |
|-----|-------|---------|------|
| shared | 1 | ~133 | 类型定义 |
| tech-debt | 5 | ~2,880 | 技术债务分析全流程 |
| cost-estimator | 4 | ~2,272 | 成本估算全流程 |
| on-call | 4 | ~3,313 | 故障处理全流程 |
| 集成层 | 2 | ~113 | 入口 + CLI |
| **总计** | **16** | **~8,711** | |

---

*文档最后更新: 2026-04-05*
*基于 Engineering Intelligence Suite v0.1.0 代码库实际分析*
