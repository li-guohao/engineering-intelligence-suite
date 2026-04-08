# On-Call Assistant

## Description
AI 驱动的故障响应助手。在告警触发时自动收集上下文（Git 提交、部署记录、错误日志），生成带置信度评分的诊断假设，输出结构化的排查步骤和命令，并在故障解决后一键生成 Postmortem 复盘报告并沉淀至知识库。目标是缩短 MTTR（平均恢复时间），消除凌晨 3 点救火时的混乱与信息孤岛。

## Capabilities

### 自动化上下文收集（Context Collector）
- **Git 历史采集**：按时间窗口拉取最近提交记录、变更文件列表、涉及开发者
- **部署记录推断**：通过 Git Tag / deploy 关键词 / 最新提交自动识别最近部署版本
- **错误日志搜索**：基于告警关键词在指定目录递归搜索匹配日志，自动推断日志级别和时间戳
- **服务状态检测**：可选获取服务运行状态、运行时间、近期错误数
- **摘要生成**：将所有收集到的信息聚合为结构化摘要，供下游诊断引擎消费

### 智能诊断引擎（Diagnostician）
- **8 类故障模式知识库**：代码变更、配置问题、第三方依赖、基础设施、数据问题、资源耗尽、流量突增、未知原因
- **假设生成与排序**：基于关键词匹配 + 严重度加成 + 近期提交加成计算假设似然度，输出 3–5 个排序后的诊断假设
- **验证步骤编排**：每个假设附带 3 步可执行的验证操作，含预期结果和具体命令
- **多平台日志命令**：针对 Linux / Kubernetes / CloudWatch 等平台生成对应的排查命令
- **置信度评估**：综合最高假设得分与平均得分，输出 high / medium / low 三级置信度

### 一键复盘报告（Postmortem Generator）
- **完整时间线构建**：从检测 → 响应 → 排查 → 缓解 → 恢复五阶段自动组装事件时间线
- **根因分析报告**：确认根因 + 促成因素 + 检测方法的结构化分析
- **影响评估**：面向用户影响、受影响用户数、SLA 违约判定、数据丢失评估
- **改进措施生成**：基于故障特征自动生成 P0–P3 优先级的 Action Items，按 immediate / 1-week / 1-month / quarter 时间维度分组
- **经验教训提取**：四维度总结（What Went Well / What Could Improve / Surprises / Action Items）
- **关键指标统计**：MTTR、MTTI、检测到恢复总耗时、响应效率比

### 知识库系统（Knowledge Base）
- **结构化条目存储**：每次故障的完整快照（症状、诊断路径、根因、解决方案、改进措施）
- **TF-IDF 相似度检索**：基于症状向量余弦相似度查找历史相似案例
- **复合条件查询**：支持全文搜索 + 服务名过滤 + 类别/严重度/标签/时间范围多维度筛选
- **统计分析面板**：按类别/环境/严重度/月度的分布统计，Top 标签和 Top 根因排行
- **维护建议生成**：自动检测高频故障类别、生产环境集中度、低置信度趋势、重复性根因等风险信号
- **Postmortem 一键导入**：从复盘报告自动提取关键字段录入知识库
- **持久化支持**：JSON 格式导出/导入，支持增量合并

## When to Use

| 场景 | 适用理由 |
|------|----------|
| PagerDuty / OpsGenie / Slack 凌晨告警触发 | 秒级收集上下文，快速定位可能根因 |
| 故障排查过程中上下文散落在多个系统 | 统一聚合 Git + 日志 + 部署信息 |
| 故障解决后需要结构化复盘文档 | 一键生成专业级 Postmortem 报告 |
| 周/双周知识库巡检 | 识别重复性根因和系统性风险模式 |
| 新成员 Onboarding 故障响应流程 | 通过历史案例学习团队故障模式 |

## How to Use

### Alert 模式（主动告警响应）
```
/on-call alert "Payment service timeout, error rate > 50%"
```
接收原始告警文本 → 自动解析服务名/严重度/关键词 → 收集上下文 → 生成诊断假设 → 输出结构化建议。

### Diagnose 模式（主动深度排查）
```
/on-call diagnose "User login failures" --service auth --since "6h"
```
手动输入问题描述，支持自定义参数（时间范围、服务名、日志路径），执行深度上下文收集和多轮假设验证。

### Postmortem 模式（故障复盘）
```
/on-call postmortem --service payment --duration "45min" \
  --root-cause "Redis connection pool exhausted after deployment" \
  --resolver "zhangsan" --severity SEV-1
```
收集故障解决信息 → 构建完整时间线 → 生成改进措施和经验教训 → 输出 Markdown/JSON 格式的完整复盘报告。

### Knowledge Base 模式（知识库管理）
```
/on-call kb search "database connection timeout connection pool" --limit 5
/on-call kb similar "CPU spike memory leak error rate"
/on-call kb stats
/on-call kb import <postmortem-report.json>
```
支持全文搜索、相似案例检索、统计分析和 Postmortem 导入。

## Output

### Alert/Diagnose 输出结构
```
┌─────────────────────────────────────────────────────┐
│  🚨 Incident Response Report                        │
│  Incident ID: {incident-id}                         │
│  Generated: {timestamp}                             │
│  Confidence: {high/medium/low}                      │
├─────────────────────────────────────────────────────┤
│  Context Summary:                                   │
│    • Alert: [{severity}] {service} - {message}      │
│    • Recent Commits: N (M authors)                  │
│    • Last Deployment: v{version} @ {time}           │
│    • Error Logs Found: N entries                    │
│                                                     │
│  🔍 Diagnostic Hypotheses (ranked by likelihood):   │
│  ┌────┬──────────────────────────┬──────┬──────────┐ │
│  │ #  │ Hypothesis               │ Like │ Category │ │
│  ├────┼──────────────────────────┼──────┼──────────┤ │
│  │ 1  │ {hypothesis-1}          │ 72%  │ 📝 code   │ │
│  │ 2  │ {hypothesis-2}          │ 55%  │ 🔗 dep    │ │
│  │ 3  │ {hypothesis-3}          │ 40%  │ ⚙️ config │ │
│  └────┴──────────────────────────┴──────┴──────────┘ │
│                                                     │
│  ✅ Suggested First Action:                         │
│  {action} ({command})                               │
│                                                     │
│  📎 Verification Steps for #1:                      │
│  Step 1: {action} → Expected: {outcome}             │
│  Step 2: {action} → Expected: {outcome}             │
│  Step 3: {action} → Expected: {outcome}             │
└─────────────────────────────────────────────────────┘
```

### Postmortem 输出结构
```
┌─────────────────────────────────────────────────────┐
│  🚨 Postmortem Report: {title}                      │
│  Date: {date} | Duration: {dur} | Severity: {sev}  │
├─────────────────────────────────────────────────────┤
│  Executive Summary:                                 │
│  • 发生了什么: {one-line summary}                   │
│  • 根本原因: {root cause}                           │
│  • 影响范围: {users affected}                       │
│  • 如何解决: {detection method}                     │
│                                                     │
│  Timeline (5 phases):                               │
│  🔴 Detection → 🟡 Response → 🔵 Investigation     │
│  → 🟣 Mitigation → 🟢 Resolution                   │
│                                                     │
│  Root Cause Analysis:                               │
│  • Confirmed Root Cause                             │
│  • Contributing Factors                             │
│  • Detection Method                                 │
│                                                     │
│  Impact Assessment:                                 │
│  • User Facing / Users Affected / SLA Breach       │
│                                                     │
│  Metrics:                                           │
│  • MTTR: {X}min · MTTI: {Y}min                     │
│  • Detection→Resolution: {Z}min                     │
│                                                     │
│  Action Items (by timeline):                        │
│  • Immediate / Short-term / Medium-term / Long-term │
│                                                     │
│  Lessons Learned (4 categories)                     │
└─────────────────────────────────────────────────────┘
```

### Knowledge Base 输出
- **Search Result**: 匹配条目列表 + 相关性评分 + 匹配原因
- **Similar Match**: 相似案例 + 余弦相似度百分比 + 共同症状/差异点 + 建议
- **Stats**: 总条目数、各类别/环境/严重度分布、Top 标签、Top 根因、时间跨度
- **Maintenance Suggestions**: 优先级排序的维护建议（高频类别、环境集中度、置信度警告、重复根因）

## Parameters

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `alert/message` | string | — | 告警文本或问题描述（必填） |
| `--service` | string | auto-detect | 目标服务名称（从告警文本中自动提取） |
| `--severity` | string | from alert | 严重级别覆盖：`critical` / `warning` / `info` 或 `SEV-1` ~ `SEV-5` |
| `--since` | string | `24h` | Git 历史采集时间窗口（支持 `2h` / `6h` / `24h` / `7d` 等） |
| `--log-paths` | string[] | `['./logs', './var/log']` | 日志文件搜索目录列表 |
| `--max-log-entries` | number | `50` | 最大日志匹配条目数 |
| `--format` | string | `markdown` | 输出格式：`markdown` / `json` |
| `--kb-path` | string | `~/.eis/knowledge-base.json` | 知识库文件路径 |
| `--max-hypotheses` | number | `5` | 最大诊断假设数量 |
| `--resolver` | string | — | 故障处理人姓名（postmortem 模式必填） |
| `--root-cause` | string | — | 确认的根因描述（postmortem 模式必填） |
| `--duration` | string | — | 故障持续时间（如 `45min`，postmortem 模式必填） |
| `--limit` | number | `50` | 知识库查询返回条目上限 |
| `--auto-save` | boolean | `false` | 是否自动保存知识库变更到磁盘 |

## Examples

```bash
# 快速告警响应
/on-call alert "Order service returning 500 errors"

# 带参数的完整排查
/on-call diagnose "User login failures" --service auth --since "6h" --log-paths "./logs,/var/log/app"

# Postmortem 复盘（故障已解决后）
/on-call postmortem --service payment-api --duration "45min" \
  --root-cause "Redis connection pool exhausted after deployment" \
  --resolver "zhangsan" --severity SEV-1 \
  --format markdown

# 知识库搜索
/on-call kb search "database connection timeout" --service payment-api --limit 10

# 相似案例检索
/on-call kb similar "CPU spike memory leak high latency error rate"

# 知识库统计与维护建议
/on-call kb stats

# 从 Postmortem 报告导入知识库
/on-call kb import ./postmortem-pm-20260405-abc123.json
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
┌──────────────────────────────────────────────────────────────┐
│                    On-Call Assistant                          │
├──────────────┬───────────────┬─────────────┬─────────────────┤
│   Context    │  Diagnostician│ Postmortem  │  Knowledge Base │
│   Collector  │               │ Generator   │                 │
├──────────────┼───────────────┼─────────────┼─────────────────┤
│ • Git 历史   │ • 8类故障模式 │ • 时间线构建 │ • TF-IDF 向量化 │
│ • 部署推断   │ • 假设生成    │ • 根因分析   │ • 余弦相似度    │
│ • 日志搜索   │ • 排序算法    │ • 影响评估   │ • 复合查询      │
│ • 摘要生成   │ • 验证步骤    │ • 改进措施   │ • 统计分析      │
│              │ • 多平台命令  │ • 经验教训   │ • 维护建议      │
│              │ • 置信度评估  │ • Markdown   │ • 持久化        │
└──────────────┴───────────────┴─────────────┴─────────────────┘
                            │
                ┌───────────▼─────────┐
                │   Report Renderer    │
                │  (Markdown / JSON)   │
                └─────────────────────┘
```

**数据流**：

```
Alert Text / User Input
       │
       ▼
┌──────────────┐
│ Context      │ ──→ IncidentContext { alert, gitContext, logContext, serviceStatus }
│ Collector    │
└──────┬───────┘
       │ context
       ▼
┌──────────────┐
│ Diagnostician│ ──→ DiagnosticResult { hypotheses[], meta{ confidence, suggestedFirstAction } }
└──────┬───────┘
       │ diagnosticResult (optional)
       ▼
┌──────────────┐     ResolutionInfo
│ Postmortem   │ ──→ PostmortemReport { timeline, rootCause, impact,
│ Generator    │      improvements, lessonsLearned, stats }
└──────┬───────┘
       │ postmortemReport (optional)
       ▼
┌──────────────┐
│ Knowledge    │ ──→ KB Entry / Search Results / Stats / Suggestions
│ Base         │
└──────────────┘
```

## Tips for Best Results

### 告警响应
- **保留原始错误信息**：直接粘贴 PagerDuty/Slack 中的完整告警文本，包含错误码和堆栈信息效果最佳
- **明确服务名**：微服务架构下务必通过 `--service` 指定目标服务，避免跨服务误判
- **调整时间窗口**：刚发布后出问题用 `--since 2h`，长期问题用 `--since 7d`

### 诊断排查
- **诊断是起点不是终点**：假设仅提供排查方向，每步验证命令需人工确认结果后再决定下一步
- **利用多平台命令**：根据实际运行环境选择 Linux/Kubernetes/CloudWatch 对应的排查命令
- **多轮迭代**：首轮假设不命中时，可将验证结果作为新的输入重新诊断

### Postmortem 复盘
- **及时录入**：故障解决后立即执行 postmortem 模式，记忆最清晰时信息最准确
- **诚实填写根因**：避免归因于「偶发」或「未知」，模糊根因会削弱知识库价值
- **落实改进措施**：报告中 P0/P1 项应在下次迭代会议中跟踪闭环

### 知识库管理
- **月度巡检**：定期运行 `/on-call kb stats` 检查是否有系统性风险信号
- **丰富标签体系**：录入时添加准确的 service/category/environment 标签，提升检索精度
- **导入历史复盘**：将团队已有的 Postmortem 文档批量导入，快速建立初始知识库

## Version
**0.1.0** — Initial release

## Changelog
- `0.1.0`: 核心四模块（ContextCollector / Diagnostician / PostmortemGenerator / KnowledgeBase），8 类故障模式知识库，TF-IDF 相似度检索，Markdown/JSON 双格式输出
