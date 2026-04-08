# Cost Estimator

## Description
AI 驱动的软件开发成本估算工具。将自然语言需求分解为细粒度子任务，多维度评估复杂度与不确定度，基于 PERT 三点估算法生成带置信区间的工时预估。帮助团队用数据驱动的方式做出交付承诺，替代"拍脑袋"式的经验估算。

## Capabilities

### 自然语言需求解析
- **智能分词**：按中英文句号、感叹号、问号、分号、换行符切分段落，自动合并过短片段
- **特征点识别**：从纯文本中提取功能需求点（CRUD / UI / API / 算法 / 数据 / 认证 / 集成）
- **非功能需求分离**：独立提取性能、安全、可扩展性、可靠性、可维护性、易用性约束
- **优先级推断**：通过关键词自动标注 must-have / should-have / nice-to-have
- **语言自适应**：支持中文、英文及中英混合输入

### 智能子任务分解
- **粒度控制**：目标子任务规模 0.5–2 天/个；超限自动拆分，过小自动合并
- **标准任务类型**：setup / schema-change / api-endpoint / business-logic / ui-component / integration / testing / documentation / deployment
- **依赖关系推理**：基于任务类型自动建立前置依赖（schema → api → logic → test → deploy）
- **模块归属推断**：根据描述关键词映射到 user-module / order-module / payment-module 等业务模块
- **验收标准生成**：为每个子任务自动生成默认验收条件

### 多维度复杂度评估

**技术复杂度（5 维，1–5 分）**：

| 维度 | 权重 | 说明 |
|------|------|------|
| 代码库复杂度 | 25% | 目标代码的质量和结构化程度 |
| 架构影响范围 | 20% | 改动涉及的模块/层级数量 |
| 新技术引入 | 20% | 是否使用团队不熟悉的技术栈 |
| 数据迁移复杂度 | 15% | 是否涉及数据结构变更或迁移脚本 |
| 集成点数量 | 20% | 外部系统/API 交互数量 |

**不确定度（4 维，1–5 分）**：

| 维度 | 权重 | 说明 |
|------|------|------|
| 需求清晰度 | 30% | 需求文档的明确性和详细程度 |
| 外部依赖风险 | 25% | 第三方 API/服务的稳定性 |
| 团队经验 | 25% | 对相关技术栈的熟悉程度 |
| 范围蔓延风险 | 20% | 需求边界是否存在扩展可能 |

**熟悉度调整因子（基于 Git 历史）**：
- 分析窗口内目标文件的提交频率、作者多样性、最近修改时间
- 输出范围 [0.5, 1.5]：0.5 = 非常熟悉（加速 50%），1.5 = 完全陌生（需额外 50%）

### PERT 三点估算
- **乐观值 (O)**：`base_min × complexity_multiplier × (1 - uncertainty × 0.1)`
- **最可能值 (M)**：`base_mode × complexity_multiplier`
- **悲观值 (P)**：`base_max × complexity_multiplier × (1 + uncertainty × 0.2)`
- **期望值 (E)**：`(O + 4M + P) / 6` — Beta 分布加权平均
- **标准差 (σ)**：`(P - O) / 6`
- **95% 置信区间**：`[E - 2σ, E + 2σ]`

每种任务类型有独立的 `{ min, mode, max }` 基准工时配置。

### 关键路径分析
- 基于 Kahn 算法的拓扑排序检测循环依赖
- 动态规划求解最长路径（关键路径）
- 并行度因子计算：`criticalPathExpected / totalExpected`
- 调整后总工期 = `max(criticalPathLength, totalExpected × (0.4 + parallelismFactor × 0.6))`

### 风险标记与建议
- 高不确定度任务（≥ 4）自动标红预警
- 高 P/O 比率任务提示估算方差过大
- 输出可操作建议：哪些任务需要进一步调研、哪里应预留 buffer、建议的里程碑划分

### 多格式输出
- **Markdown**：人类可读的结构化报告，含表格、Emoji 指示器、执行摘要
- **JSON**：机器可消费的结构化数据，便于 CI/CD 集成或二次处理
- **GitHub Issues**（可选）：直接生成可导入的 Issue 批量创建格式

## When to Use

| 场景 | 适用理由 |
|------|----------|
| Sprint 规划 | 为新功能提供数据驱动的工时预估，辅助容量分配 |
| 向干系人做交付承诺前 | 用置信区间量化承诺风险，避免过度承诺 |
| 新项目接手/Onboarding | 快速理解项目范围和工作量分布 |
| 组合规划与资源分配 | 跨项目比较工作量，优化资源调度 |
| 校准团队估算准确度 | 定期对比实际 vs 预估，持续改进估算模型 |

## How to Use

### 快速估算
```
/cost-estimate "Implement user authentication with OAuth2 support"
```
对单条需求进行快速估算，输出摘要级结果。

### 详细分析
```
/cost-estimate analyze "Build a real-time dashboard with charts" --format markdown --top 30
```
完整分析模式：含子任务拆解、复杂度评分详情、PERT 三点估算、关键路径、风险建议。

### 从文件读取需求
```
/cost-estimate file ./requirements.txt --output ./estimation-report.md
```
从文本文件批量读取需求，生成完整报告并写入指定路径。

### 交互式模式
```
/cost-estimate interactive
```
逐步引导式估算：每步确认分解结果，支持手动调整粒度和复杂度评分。

### 带成本计算
```
/cost-estimate "Refactor auth module to use JWT" --rate 800 --format json
```
传入日费率（元/天），在报告中附加成本估算（乐观/悲观/期望成本）。

## Output

### 报告结构
```
┌─────────────────────────────────────────────────────┐
│  💰 Cost Estimate Report                            │
│  Requirement: {requirement-summary}                 │
│  Generated: {timestamp}                              │
│  Version: 0.1.0                                      │
├─────────────────────────────────────────────────────┤
│  Executive Summary:                                  │
│    • Total Tasks: N                                  │
│    • Expected: X.X days (~Y weeks)                   │
│    • 95% CI: [A.X – B.X] days                        │
│    • Critical Path: K tasks                          │
│    • Confidence: {high/medium/low}                    │
│                                                     │
│  ── Task Breakdown ──                                │
│  | #  | Task                  | Type     | E(天) | σ  │
│  |----|-----------------------|----------|-------|---│
│  | 1  | {task-title}          | {type}   | 1.5   |0.4│
│  | ... | ...                   | ...      | ...   |...│
│                                                     │
│  ── Critical Path ──                                 │
│  task-1 → task-3 → task-7 → task-9                  │
│  (determines minimum project duration)               │
│                                                     │
│  ── Risk Assessment ──                               │
│  🔴 High Uncertainty: task-X (uncertainty=4)        │
│  🟡 Wide Variance: task-Y (P/O ratio > 5)           │
│                                                     │
│  ── Recommendations ──                               │
│  1. ...                                             │
└─────────────────────────────────────────────────────┘
```

### 严重程度指示器
| 指示器 | 含义 | 判断条件 |
|--------|------|----------|
| 🔴 高风险 | 需要重点关注 | uncertainty ≥ 4 或 P/O ratio > 5 |
| 🟡 中风险 | 存在一定波动 | uncertainty = 3 或 P/O ratio 3–5 |
| 🟢 低风险 | 估算相对可靠 | uncertainty ≤ 2 且 P/O ratio < 3 |

### 复杂度等级对照
| 等级 | 标签 | 含义 |
|------|------|------|
| 1 | trivial | 代码清晰，改动小，无外部依赖 |
| 2 | simple | 有一定复杂度但可控 |
| 3 | moderate | 中等复杂度，需仔细设计 |
| 4 | complex | 涉及多个模块，需要协调 |
| 5 | very-complex | 高复杂度遗留系统或跨层改动 |

### 不确定度等级对照
| 等级 | 标签 | 含义 |
|------|------|------|
| 1 | low | 需求明确，风险可控 |
| 2 | medium | 有少量不确定因素 |
| 3 | high | 存在一定风险点 |
| 4 | very-high | 多个不确定来源 |
| 5 | extreme | 高度不确定，需进一步调研 |

## Parameters

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `requirement` | string | — | 需求文本或文件路径 |
| `--format` | string | `markdown` | 输出格式：`markdown` / `json` |
| `--output` | string | — | 输出文件路径（仅 markdown 格式） |
| `--top` | number | `20` | 详情展示的任务数量上限 |
| `--granularity` | string | `auto` | 任务粒度：`fine`（精细）/ `coarse`（粗粒）/ `auto`（自动） |
| `--rate` | number | — | 日费率（元/天），用于成本计算 |
| `--confidence` | string | `95` | 置信区间级别：`90` / `95` / `99` |
| `--git-days` | number | `90` | Git 历史分析窗口（天） |
| `--no-familiarity` | boolean | `false` | 禁用基于 Git 的熟悉度调整 |

## Examples

```bash
# 快速单行估算
/cost-estimate "Add dark mode toggle to settings page"

# 完整分析 + 成本计算 + JSON 输出
/cost-estimate "Refactor auth module to use JWT" --rate 800 --format json

# 从需求文档批量分析
/cost-estimate file ./PRD.md --output ./estimate.md

# 自定义粒度 + 置信级别
/cost-estimate "Migrate database from MySQL to PostgreSQL" --granularity fine --confidence 99

# 中文需求
/cost-estimate "实现用户注册登录功能，支持手机号验证码和微信授权登录"

# 关闭熟悉度调整（适用于新仓库或无 Git 历史的场景）
/cost-estimate "Build new feature from scratch" --no-familiarity
```

## Integration

兼容以下 AI 编程助手：

| 平台 | 兼容性 | 备注 |
|------|--------|------|
| Claude Code | ✅ 主要支持 | Native skill 协议 |
| Cursor | ✅ 完整支持 | `.cursorrules` 集成 |
| OpenClaw | ✅ 完整支持 | Skill protocol 兼容 |
| Codex CLI | ✅ 完整支持 | Instruction-based 模式 |
| Gemini CLI | ✅ 完整支持 | Custom instruction 支持 |
| Windsurf | ⚠️ 部分支持 | 通过自定义命令 |
| GitHub Copilot | ⚠️ 部分支持 | 通过 workspace instructions |

## Architecture

```
┌──────────────────────────────────────────────────────────┐
│                    Cost Estimator                         │
├──────────────┬───────────────┬───────────────────────────┤
│   Parser     │    Scorer     │       Calculator          │
│  需求解析器   │  复杂度评分器  │      PERT 计算引擎         │
├──────────────┼───────────────┼───────────────────────────┤
│ • 文本分词    │ • 技术复杂度   │ • 三点估算生成            │
│ • 特征点提取  │   (5维×权重)  │ • PERT 公式计算           │
│ • 子任务分解  │ • 不确定度     │ • 关键路径分析            │
│ • 依赖图构建  │   (4维×权重)  │ • 并行度因子              │
│ • 元数据评估  │ • Git熟悉度   │ • 项目汇总                │
│              │   调整因子     │ • 置信区间                │
└──────────────┴───────────────┴───────────────────────────┘
                           │
                   ┌───────▼────────┐
                   │   Reporter     │
                   │  报告生成器     │
                   └────────────────┘
```

**数据流**：

```
Requirement Text
       │
       ▼
  ┌─────────┐
  │ Parser  │ ──→ ParsedRequirement { featurePoints, subTasks, dependencyGraph, metadata }
  └────┬────┘
       │ 每个 subTask
       ▼
  ┌─────────┐
  │ Scorer  │ ──→ ComplexityAssessment { technicalComplexity, uncertainty, familiarityAdjustment }
  └────┬────┘
       │ subTask + assessment 配对
       ▼
  ┌─────────────┐
  │ Calculator  │ ──→ TaskEstimate[] + ProjectEstimate { expected, CI, criticalPath, ... }
  └────┬────────┘
       │
       ▼
  ┌──────────┐
  │ Reporter │ ──→ Markdown / JSON
  └──────────┘
```

## Tips for Best Results

### 需求撰写
- **具体化验收标准**："用户可以通过 Google 账号登录" 比 "添加认证" 有效得多
- **明确非功能约束**：显式声明性能要求（"响应 < 200ms"）、并发量（"支持 10K 并发用户"）、安全等级
- **先拆 Epics 再估算**：大型史诗故事应先拆分为 User Story 粒度再逐条输入
- **避免模糊词汇**：减少使用"大概"、"可能"、"等等"、"之类"等词

### 估算校准
- **定期回溯对比**：记录实际工时与估算值的偏差，用于调整团队基准参数
- **关注高偏差任务**：重点复盘 P/O 比率 > 5 的任务，找出系统性偏差来源
- **调整基准工时**：如果团队普遍比基准快/慢 30%，可通过配置文件调整 TYPE_BASE_HOURS

### Agent 使用
- **粒度选择**：需求少于 3 个特征点时用 `fine`，超过 6 个时用 `coarse`，其余交给 `auto`
- **Git 集成**：在有 Git 历史的仓库中启用熟悉度调整可获得更准确的个性化估算
- **成本模式**：传入 `--rate` 时会同时输出货币金额，适合向管理层汇报

## Version
**0.1.0** — Initial release

## Changelog
- `0.1.0`: 核心引擎（Parser / Scorer / Calculator），PERT 三点估算，关键路径分析，Markdown/JSON 报告，Git 熟悉度调整
