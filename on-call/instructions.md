# On-Call Assistant - Agent Instructions

## Execution Protocol

> **核心原则**：始终输出有效结果。任何边界情况必须优雅降级，禁止因异常输入导致流程崩溃。故障场景下用户本身已处于压力状态，Agent 输出必须清晰、可操作、不增加认知负担。

---

## 场景 1：Alert 告警响应

### 适用条件
PagerDuty / OpsGenie / Slack / 钉钉 / 企业微信 等渠道触发的告警文本被粘贴到 Agent 时自动进入此模式。

### Step 1: 告警信息解析

#### 1.1 输入接收与校验

| 输入情况 | 处理策略 |
|----------|----------|
| `null` / `undefined` / 空字符串 / 纯空白 | 返回错误提示："请提供告警信息文本"，附带 alert 模式的使用示例 |
| 长度 < 5 字符 | 标记为 `clarity = 'vague'`，在输出中提示"告警信息过短，建议补充错误码或完整堆栈"，但仍继续执行 |
| 长度 > 10000 字符 | 截取前 10000 字符并警告，避免上下文窗口溢出 |

#### 1.2 关键字段解析

从原始告警文本中提取结构化信息：

```typescript
function parseAlertInput(rawText: string): AlertInfo {
  const trimmed = rawText.trim();

  // 服务名提取 — 按优先级尝试以下策略
  let service = extractServiceName(rawText);

  // 严重度提取
  let severity: AlertInfo['severity'] = 'warning';  // 默认 warning
  const upperText = rawText.toUpperCase();
  if (upperText.includes('SEV-1') || upperText.includes('CRITICAL') || upperText.includes('P0')) {
    severity = 'critical';
  } else if (upperText.includes('SEV-3') || upperText.includes('SEV-4') || upperText.includes('INFO')) {
    severity = 'info';
  }

  // 来源推断
  let source: string | undefined;
  if (upperText.includes('PAGERDUTY')) source = 'PagerDuty';
  else if (upperText.includes('OPSGENIE')) source = 'OpsGenie';
  else if (upperText.includes('SLACK') || upperText.includes('钉钉') || upperText.includes('企业微信')) source = 'IM';
  else if (upperText.includes('CLOUDWATCH') || upperText.includes('DATADOG') || upperText.includes('GRAFANA')) source = 'Monitoring';

  // Labels 提取（key=value 格式）
  const labels = extractLabels(rawText);

  return {
    service,
    severity,
    message: trimmed,
    timestamp: new Date().toISOString(),
    source,
    labels,
  };
}
```

**服务名提取策略**（`extractServiceName`）：

| 策略 | 匹配模式 | 示例 |
|------|----------|------|
| 显式标注 | `service=xxx` / `service:xxx` / `【xxx】` | `service=payment-api` → `payment-api` |
| 方括号包裹 | `[xxx]` 或 `「xxx」` 内的服务名 | `[order-service] timeout` → `order-service` |
| 常见关键词 | payment / order / auth / user / api / gateway / worker | 含 `payment` → `payment-service` |
| 兜底 | 取文本前两个有意义的词 | 无法识别时返回 `unknown-service` |

### Step 2: 自动上下文收集

调用 `ContextCollector.collect(alertInfo, options)` 执行并行收集：

```typescript
const context = await contextCollector.collect(alertInfo, {
  projectPath: options.projectPath ?? process.cwd(),
  timeWindowHours: parseTimeWindow(options.since ?? '24h'),
  logSearchPaths: options.logPaths ?? ['./logs', './var/log'],
  maxLogEntries: options.maxLogEntries ?? 50,
  includeServiceStatus: options.includeServiceStatus ?? false,
});
```

**收集项与降级策略**：

| 收集项 | 数据源 | 成功条件 | 降级处理 |
|--------|--------|----------|----------|
| Git 提交记录 | `git log --since="N hours ago"` | Git 仓库 + 有提交记录 | 返回空数组，摘要中注明"非 Git 仓库或无近期变更" |
| 部署版本 | Git Tag → deploy 关键词 → 最新提交 | 任一策略命中 | 返回 null，摘要中跳过部署信息 |
| 错误日志 | 文件系统递归搜索 | 目录存在且含匹配文件 | 返回空数组，提示检查日志路径配置 |
| 服务状态 | 系统命令 / 健康检查端点 | 服务可达 | 返回默认值 `{ isRunning: true, uptime: 'unknown' }` |

**关键词提取算法**（`extractKeywordsFromMessage`）：

```typescript
// 1. 分词 + 过滤短词（长度 <= 2 的丢弃）
// 2. 合并内置 ERROR_KEYWORDS 列表中的命中项：
//    error, exception, failed, timeout, refused, crash, fatal, panic, OOM,
//    ECONNREFUSED, ETIMEDOUT
// 3. 去重返回
```

### Step 3: 诊断假设生成

将 `IncidentContext` 传入 `Diagnostician.generateHypotheses(context, options)`：

```typescript
const diagnosticResult = diagnostician.generateHypotheses(context, {
  maxHypotheses: options.maxHypotheses ?? 5,
  minLikelihoodThreshold: 10,
  includeLogCommands: true,
});
```

**内部执行流程**：

```
1. 构建搜索文本 buildContextSearchText(context)
   └─ 拼接: alert.message + alert.service + alert.source +
       commit.messages + log.contents + keywords + label values

2. 遍历 8 类 FAILURE_PATTERNS，计算每个模式的匹配得分:
   ├─ matchScore = trigger 关键词命中数
   ├─ contextBoost = min(matchScore × 5, 20)     ← 命中越多加成越高
   ├─ severityBoost = critical?10 : warning?5 : 0 ← 严重度加成
   └─ recencyBoost = 有近期提交 && category=code-change ? 10 : 0

3. adjustedLikelihood = baseLikelihood + contextBoost + severityBoost + recencyBoost
   └─ clamp 到 [5, 95] 范围

4. 按 adjustedLikelihood 降序排列，取 top N 个（默认 5）

5. 为每个假设填充:
   ├─ 支持证据 (supportingEvidence)
   ├─ 矛盾证据 (contradictingEvidence)
   ├─ 验证步骤 (verificationSteps, 3 步)
   ├─ 多平台日志命令 (logCommands)
   └─ 预估排查时间 (estimatedInvestigationTime)

6. 计算整体置信度:
   ├─ high:  top >= 60% && avg >= 40%
   ├─ medium: top >= 40% && avg >= 25%
   └─ low:   其他情况

7. 生成建议首选动作 suggestedFirstAction
```

### Step 4: 结构化输出组装

按以下模板输出结果：

```markdown
# 🚨 Incident Response Report

**Incident ID**: {incidentId}  
**Generated**: {timestamp}  
**Confidence**: {🟢high / 🟡medium / 🔴low}

---

## 📋 Context Summary

{context.summary（由 ContextCollector 自动生成的摘要）}

---

## 🔍 Diagnostic Hypotheses

| # | Category | Hypothesis | Likelihood | Est. Time |
|---|----------|------------|------------|-----------|
| 1 | 📝 代码变更 | {hypothesis} | **{likelihood}%** | {time} |
| ... | ... | ... | ... | ... |

### Hypothesis #1: {top hypothesis}

**支持证据**:
- {evidence-1}
- {evidence-2}

**矛盾证据**:
- {contradiction-1}（如有）

**验证步骤**:

| Step | Action | Expected | Command |
|------|--------|----------|---------|
| 1 | {step.action} | {step.expected} | `{step.command}` |
| 2 | {step.action} | {step.expected} | `{step.command}` |
| 3 | {step.action} | {step.expected} | `{step.command}` |

**平台特定命令**:
- Linux: `{cmd-linux}`
- Kubernetes: `{cmd-k8s}`
- CloudWatch: `{cmd-cw}`

---

## ✅ Suggested First Action

> [{category-label}] {suggestedFirstAction}

---

*Report generated by On-Call Assistant v{version}*  
*Context collected in {duration}ms*
```

### 错误处理协议

| 错误场景 | 处理策略 |
|----------|----------|
| **Git 命令超时**（>10s） | 跳过 Git 收集，在摘要中标注"Git 操作超时，已跳过"。其他模块正常执行 |
| **日志目录不存在** | 跳过日志搜索，输出"未找到指定日志目录: {path}"，建议用户确认 `--log-paths` 配置 |
| **所有假设似然度均 < minThreshold** | 降低阈值至 5 重试一次；若仍无结果，输出一个 `unknown` 类别的兜底假设，引导用户手动排查 |
| **告警文本无法解析出服务名** | 使用 `unknown-service` 作为占位，在输出顶部高亮提示"⚠️ 未识别到服务名，请通过 --service 参数手动指定以获得更准确的诊断" |
| **ContextCollector 抛出异常** | 捕获异常，返回最小有效结构：仅包含原始告警文本和一个 unknown 类型的诊断假设，附上错误详情说明哪些数据源不可用 |

---

## 场景 2：Diagnose 主动诊断

### 适用条件
用户主动发起排查请求，通常在非紧急情况下进行深度问题分析，或 Alert 模式的首轮假设未命中时进入第二轮排查。

### Step 1: 问题描述解析

与 Alert 模式类似，但输入来源是用户手动的问题描述而非告警系统推送。

```typescript
function parseDiagnoseInput(input: string, flags: DiagnoseFlags): ParsedDiagnoseInput {
  return {
    description: input.trim(),
    service: flags.service ?? extractServiceName(input),
    severity: flags.severity ?? inferSeverityFromDescription(input),
    timeWindow: parseTimeWindow(flags.since ?? '24h'),
    logPaths: flags.logPaths?.split(',') ?? ['./logs', './var/log'],
    maxLogEntries: flags.maxLogEntries ?? 50,
    includeServiceStatus: flags.includeServiceStatus ?? true,
  };
}
```

**关键差异 vs Alert 模式**：

| 维度 | Alert 模式 | Diagnose 模式 |
|------|-----------|---------------|
| 输入来源 | 告警系统推送 | 用户手动输入 |
| 时间窗口 | 默认 24h | 可自定义（`--since 7d` 支持周级别） |
| 日志深度 | 快速采样（50 条） | 可增大（`--max-log-entries 200`） |
| 服务状态检测 | 默认关闭 | 默认开启 |
| 输出详略 | 紧凑版 | 完整版（含全部证据和命令） |

### Step 2: 深度上下文收集

Diagnose 模式下启用增强收集选项：

```typescript
const enhancedOptions: CollectOptions = {
  ...baseOptions,
  timeWindowHours: parsed.timeWindow,        // 可能是 6h / 24h / 7d
  maxLogEntries: parsed.maxLogEntries,        // 可能放大到 200+
  includeServiceStatus: true,                 // 主动模式下默认开启
};

const context = await contextCollector.collect(alertInfo, enhancedOptions);
```

**增强收集行为**：

1. **扩大 Git 窗口**：`--since 7d` 时拉取一周的提交记录，有助于发现渐进性问题
2. **更深日志采集**：增加 `maxLogEntries` 以捕获更多错误模式
3. **服务状态详情**：当 `includeServiceStatus=true` 时额外收集：
   - 进程运行时间（`ps -o etime -p {pid}`）
   - 最近错误频率（统计最近 N 分钟的错误日志条目数）
   - 资源占用快照（CPU/内存）

### Step 3: 多轮假设验证支持

Diagnose 模式支持交互式验证循环：

```
初始诊断输出
     │
     ▼
用户反馈: "假设 #1 已排除，不是代码变更问题"
     │
     ▼
重新诊断: 排除 code-change 类别，重新计算剩余假设排序
     │
     ▼
用户反馈: "假设 #2 的验证步骤第 2 步确认了 Redis 连接异常"
     │
     ▼
深入分析: 针对 dependency/resource-exhaustion 类别生成更细粒度的子假设
```

**排除机制实现**：

```typescript
function reDiagnose(
  context: IncidentContext,
  excludedCategories: RootCauseCategory[],
  userFeedback: string,
  previousResult: DiagnosticResult,
): DiagnosticResult {
  // 将用户反馈追加到 context 中作为新的搜索信号
  const augmentedContext = {
    ...context,
    alert: {
      ...context.alert,
      message: `${context.alert.message}\n[User Feedback: ${userFeedback}]`,
      labels: {
        ...context.alert.labels,
        excluded_categories: excludedCategories.join(','),
      },
    },
  };

  // 重新生成假设，但过滤掉已排除类别
  const result = diagnostician.generateHypotheses(augmentedContext, {
    maxHypotheses: 5,
    minLikelihoodThreshold: 8,  // 降低阈值以获得更多候选
    includeLogCommands: true,
  });

  // 从结果中移除已排除类别
  result.hypotheses = result.hypotheses.filter(
    (h) => !excludedCategories.includes(h.category),
  );

  // 在 meta 中记录排除历史
  result.meta.excludedCategories = excludedCategories;
  result.meta.previousIncidentId = previousResult.incidentId;

  return result;
}
```

### Step 4: 输出格式

Diagnose 模式使用完整输出格式，相比 Alert 模式增加以下章节：

```markdown
## 📊 Collection Details

### Git History ({timeWindow})
| Hash | Author | Message | Files Changed |
|------|--------|---------|---------------|
| {hash} | {author} | {msg} | {files} |

### Deployment Info
- **Version**: v{version}
- **Timestamp**: {timestamp}
- **Author**: {author}
- **Changes**: {changes}

### Log Analysis ({logEntries.length} entries found)
| Source File | Line | Level | Timestamp Preview |
|-------------|------|-------|-------------------|
| {file}:{line} | {level} | {ts} | {content-preview} |

### Service Status
- **Running**: ✅ / ❌
- **Uptime**: {uptime}
- **Recent Errors**: {count} (last 10min)

---

## 🔄 Follow-up Commands

如果以上假设未能定位问题，可使用以下方式继续排查：

\`\`\`bash
# 缩小范围到特定服务
/on-call diagnose "{refined-description}" --service {specific-svc} --since "1h"

# 扩大日志搜索范围
/on-call diagnose "{description}" --log-paths "./logs,/var/log/app,/var/log/nginx" --max-log-entries 200

# 排除已验证的假设类别
# （在反馈中说明"已排除 xxx"即可触发重新诊断）
\`\`\`
```

### 输入/输出示例

**输入**：
```
/on-call diagnose "Payment API latency spike during peak hours, P99 > 2s" \
  --service payment-api --since "6h" --log-paths "./logs"
```

**输出要点**：
1. Context Summary 展示 6 小时内的 12 次提交、最新部署 v2.3.1、37 条错误日志
2. Top 3 假设：资源耗尽(68%) > 流量突增(52%) > 第三方依赖(35%)
3. 假设 #1 验证步骤含具体的 `top` / `netstat` / kubectl 命令
4. Suggested First Action: `[🖥️ 基础设施] 检查系统资源使用情况 (命令: top -bn1 | head-20)`

---

## 场景 3：Postmortem 故障复盘

### 适用条件
故障已解决、根因已确认后，用于生成结构化的复盘文档并沉淀经验。

### Step 1: 解决信息收集

用户需提供以下必填信息（通过参数或交互式引导）：

```typescript
interface ResolutionInput {
  rootCause: string;          // 确认的根因描述（必填）
  resolution: string;         // 解决方案描述（必填）
  resolver: string;           // 处理人姓名（必填）
  downtimeMinutes: number;    // 停机时长（分钟）（必填）
  severity: 'SEV-1' | 'SEV-2' | 'SEV-3' | 'SEV-4' | 'SEV-5';  // 必填
  resolvedAt?: string;        // ISO 时间戳（默认当前时间）
  usersAffected?: number;     // 受影响用户数（可选）
}
```

**参数校验规则**：

| 字段 | 校验规则 | 错误提示 |
|------|----------|----------|
| `rootCause` | 非空字符串，长度 ≥ 5 | "根因描述不能为空，请简要说明故障的根本原因" |
| `resolution` | 非空字符串，长度 ≥ 5 | "解决方案不能为空，请说明采取了什么修复措施" |
| `resolver` | 非空字符串 | "处理人不能为空，请填写实际执行修复的人员姓名" |
| `downtimeMinutes` | ≥ 0 的数字 | "停机时长必须为非负数（单位：分钟）" |
| `severity` | SEV-1 ~ SEV-5 | "严重级别必须是 SEV-1 ~ SEV-5 之一" |

### Step 2: 报告生成

调用 `PostmortemGenerator.generate(context, resolution, options)`：

```typescript
const report = postmortemGenerator.generate(
  incidentContext,              // 来自 Step 1/2 的上下文（Alert/Diagnose 模式的产物）
  resolutionInfo,               // 用户提供的解决信息
  {
    diagnosticResult: diagnosticResult ?? undefined,  // 可选：复用之前的诊断结果
    outputFormat: options.format ?? 'markdown',
  },
);
```

**报告生成流水线**：

```
IncidentContext + ResolutionInfo + DiagnosticResult?(optional)
       │
       ▼
┌───────────────────────────────────────────┐
│ 1. buildTimeline()                        │
│    ├─ detection:  告警触发事件             │
│    ├─ response:   开始收集上下文           │
│    ├─ investigation:                      │
│    │   ├─ 最近代码变更                    │
│    │   ├─ 定位到的错误日志                │
│    │   └─ 诊断引擎生成假设                │
│    ├─ mitigation: 实施修复/恢复操作        │
│    └─ resolution: 服务恢复确认            │
│    → 按 phase order + timestamp 排序       │
├───────────────────────────────────────────┤
│ 2. buildRootCauseAnalysis()               │
│    ├─ confirmedRootCause (来自用户输入)    │
│    ├─ contributingFactors (自动推断)       │
│    │   ├─ 近期提交数量 > 0?               │
│    │   ├─ 错误日志 > 10 条?               │
│    │   ├─ severity = critical?            │
│    │   └─ top hypothesis evidence?        │
│    └─ detectionMethod (自动拼接)           │
├───────────────────────────────────────────┤
│ 3. buildImpact()                          │
│    ├─ userFacing: SEV-1/2 → true          │
│    ├─ usersAffected: 来自用户输入          │
│    ├─ slaBreach: downtime > 15min(user) / 60min(other) │
│    └─ dataLoss: 默认 false                │
├───────────────────────────────────────────┤
│ 4. generateImprovements()                 │
│    ├─ 无日志? → P1 监控完善              │
│    ├─ 提交过多(>5)? → P1 变更审核         │
│    ├─ MTTR > 30min? → P0/P1 自动化工具    │
│    ├─ confidence=low? → P2 知识库建设     │
│    ├─ critical+downtime>15min? → P0 容错  │
│    ├─ recentErrors>50? → P1 告警阈值      │
│    └─ 兜底: P3 定期复盘                   │
│    → 按 priority×timeline 加权排序         │
├───────────────────────────────────────────┤
│ 5. extractLessons()                        │
│    ├─ what-went-well (1~2 条)             │
│    ├─ what-could-improve (0~4 条)         │
│    ├─ surprise (0~2 条)                   │
│    └─ action-item (1~2 条)                │
├───────────────────────────────────────────┤
│ 6. calculateStats()                       │
│    ├─ MTTR = downtimeMinutes              │
│    ├─ MTTI = min(collectionDelay, MTTR)   │
│    └─ Detection→Resolution 总耗时         │
└───────────────────────────────────────────┘
       │
       ▼
  PostmortemReport 对象
       │
       ▼
  renderMarkdown() / renderJson()
```

### Step 3: 渲染输出

**Markdown 报告包含以下章节**（顺序固定）：

1. **标题头** — Report ID、日期、持续时间、严重级别
2. **Executive Summary** — 发生了什么 / 根本原因 / 影响范围 / 如何解决（各一行）
3. **Timeline 表格** — Phase / Time / Event / Actor / Evidence 五列
4. **Root Cause Analysis** — Confirmed Root Cause / Contributing Factors / Detection Method
5. **Impact Assessment** — User Facing / Users Affected / Data Loss / SLA Breach / Revenue Impact(可选)
6. **Metrics** — MTTR / MTTI / Detection→Resolution / Response Efficiency
7. **Action Items & Improvements** — 按 Immediate / Short-term / Medium-term / Long-term 分组
8. **Lessons Learned** — 四维度分类展示（What Went Well / What Could Improve / Surprises / Action Items）
9. **页脚** — 版本号、Report ID、生成时间戳

### Step 4: 知识库导入（可选联动）

生成 Postmortem 后自动提示用户是否导入知识库：

```markdown
---

> 💡 **提示**: 此复盘报告可导入知识库供未来相似故障参考。
>
> ```bash
> /on-call kb import ./postmortem-{reportId}.json
> ```
>
> 或在下次执行时附加 `--kb-import` 标志自动导入。
```

### 与其他模块的交互

| 依赖模块 | 交互方式 | 数据流向 |
|----------|----------|----------|
| ContextCollector | 复用其 `IncidentContext` 输出 | Context → Postmortem |
| Diagnostician | 可选传入 `DiagnosticResult` 以丰富时间线和促成因素 | DiagnosticResult → Postmortem.timeline / .rootCauseAnalysis |
| KnowledgeBase | Postmortem 生成后可一键导入 | PostmortemReport → KnowledgeBase.importFromPostmortem() |

### 输入/输出示例

**输入**：
```
/on-call postmortem --service payment-api --duration "45min" \
  --root-cause "Redis connection pool exhausted after deployment v2.3.1 increased traffic handling" \
  --resolver "zhangsan" --severity SEV-1 --users-affected 5000
```

**输出要点**：
1. Report ID: `PM-20260405-A3F2B1`
2. Timeline 包含 6–8 个关键事件节点
3. Root Cause 明确指向 Redis 连接池耗尽
4. Improvements 包含 4–6 项措施（P0: 容错评估, P1: 连接池监控, P2: 知识库建设...）
5. Lessons 包含 5–8 条经验教训
6. Stats: MTTR=45min, MTTI=8min, Detection→Resolution=53min

### 错误处理协议

| 错误场景 | 处理策略 |
|----------|----------|
| **缺少必填参数**（rootCause / resolver / downtimeMinutes / severity） | 中止生成，列出所有缺失参数及其格式要求，提供完整的命令示例 |
| **downtimeMinutes 为负数** | 取绝对值并发出警告；若仍为 0 则标记为"瞬间恢复" |
| **IncidentContext 为空**（未先运行 Alert/Diagnose 模式） | 使用最小化上下文构建报告：仅有告警信息和用户提供的解决信息，Timeline 仅含 detection 和 resolution 两个节点 |
| **Markdown 渲染失败** | 降级为 JSON 格式输出，附上错误说明 |
| **diagnosticResult 引用了不存在的 hypothesis** | 忽略该引用，不影响报告其余部分的生成 |

---

## 场景 4：Knowledge Base 知识库管理

### 适用条件
日常运维中的知识沉淀、故障案例检索、统计分析、维护决策辅助。

### Step 1: 条目录入（add）

#### 1.1 直接录入

```typescript
const entry = knowledgeBase.add({
  incident: {
    service: 'payment-api',           // 必填
    severity: 'SEV-1',                 // 必填
    shortDescription: 'Redis connection pool exhausted',  // 必填
    duration: '45min',                 // 必填
  },
  symptoms: {
    alerts: ['HighLatency', 'ErrorRateIncreased'],    // 至少需要一个
    errors: ['ETIMEDOUT', 'ECONNREFUSED'],             // alerts/errors/metrics 至少一非空
    metrics: ['CPU > 85%', 'Memory critical'],
    userReports: ['Cannot complete payment'],           // 可选
  },
  diagnosis: {
    rootCause: 'Connection pool size too small for peak load',  // 必填
    category: 'resource-exhaustion',                            // 必填
    hypothesisPath: ['Infrastructure?', 'DB overload?', 'Pool exhausted?'],
    resolution: 'Increased pool size from 10 to 50, added circuit breaker',
    resolutionType: 'config-change',  // config-change | code-fix | rollback | infra-fix | temp-workaround | other
  },
  metadata: {
    responders: ['zhangsan', 'lisi'],
    tags: ['redis', 'performance', 'payment', 'peak-hours'],
    environment: 'prod',
    confidence: 85,                  // 0-100
  },
  improvements: {
    immediate: ['Monitor pool usage metric'],
    shortTerm: ['Implement auto-scaling'],
    longTerm: ['Migrate to connection proxy'],
  },
});
```

**校验规则**：

| 字段 | 规则 | 违规处理 |
|------|------|----------|
| `incident.service` | 非空字符串 | 抛出错误，终止录入 |
| `diagnosis.rootCause` | 非空字符串 | 抛出错误，终止录入 |
| `symptoms` | alerts/errors/metrics 至少一非空 | 抛出错误，终止录入 |
| `metadata.confidence` | 0–100 范围内数字 | 抛出错误，终止录入 |
| 条目总数达到上限 (`maxEntries`) | 默认 10000 | 录入成功但输出警告，建议导出旧数据 |

#### 1.2 从 Postmortem 导入

```typescript
const importedEntry = knowledgeBase.importFromPostmortem(postmortemReport);
```

**映射规则**：

| Postmortem 字段 → KB 字段 | 映射逻辑 |
|---------------------------|----------|
| `impact.servicesAffected[0]` → `incident.service` | 取第一个受影响服务 |
| `impact.downtimeMinutes` → `incident.severity` | >60min→critical, >15min→major, else→minor |
| `impact.downtimeMinutes` → `incident.duration` | 格式化为 `{N}min` |
| Timeline 中含 alert/error 关键词的事件 → `symptoms.alerts/.errors` | 按关键词分类 |
| Timeline 中含 cpu/memory/latency 关键词 → `symptoms.metrics` | 按关键词分类 |
| `rootCause.primaryCause` → `diagnosis.rootCause` | 直接映射 |
| `rootCause.category` → `diagnosis.category` | 通过 categoryMap 映射 |
| `improvements` → `improvements.immediate/shortTerm/longTerm` | 按 P0/P1→immediate, P2→shortTerm, P3→longTerm |
| `lessonsLearned` → `diagnosis.resolution` | 拼接为分号分隔的字符串 |
| 自动添加标签 | `['postmortem-import', rootCauseCategory]` | 标记来源 |

### Step 2: 相似案例检索（findSimilar）

```typescript
const similarCases = knowledgeBase.findSimilar(
  ['HighLatency', 'timeout', 'CPU spike', 'memory leak', 'error rate increased'],
  5,  // limit
);
```

**检索算法**：

```
输入: symptoms[] (症状文本数组)
       │
       ▼
1. normalizeText(): 全部分词 + 小写 + 去除标点 + 过滤短词(≤1字符)
   → queryTokens[]

2. vectorizer.transform(queryTokens) → queryVector[]
   TF-IDF 向量化:
   - TF(term) = term_count / doc_length
   - IDF(term) = log(N / (df + 1)) + 1
   - vector[i] = TF(term_i) × IDF(term_i)

3. 遍历每个 KB entry:
   ├─ 将 entry.symptoms 各字段同样向量化 → entryVector[]
   ├─ cosineSimilarity(queryVector, entryVector)
   │   = dot(a,b) / (||a|| × ||b||)
   ├─ 应用时间衰减: similarity × timeDecay(entry.timestamp)
   │   - ≤6个月: full weight
   │   - >6个月: 30% weight (线性衰减)
   └─ 过滤: finalSimilarity ≥ similarityThreshold (默认 20)

4. 按 similarity 降序排列, 取 top limit

5. 为每个 match 计算:
   ├─ commonSymptoms: queryTokens ∩ entryTokens
   ├─ differences: queryTokens − entryTokens
   └─ recommendation:
       - >80%: "高度相似，考虑采用相同解决方案"
       - >50%: "中度相似，参考假设路径"
       - else: "部分相似，参考同类别的案例"
```

**输出示例**：

```markdown
## 🔍 Similar Incidents Found (3 cases)

### 1. [78% similar] Payment API Timeout - 2025-03-15
- **Root Cause**: Database connection pool exhausted
- **Resolution**: Increased pool size, added circuit breaker
- **Common Symptoms**: timeout, HighLatency, error rate
- **Differences**: CPU spike (current case only)
- **Recommendation**: Highly similar case (78% match). Consider applying the same resolution: Increased pool size and added circuit breaker

### 2. [52% similar] Order Service Latency - 2025-02-28
- **Root Cause**: Redis memory pressure causing GC pauses
- **Resolution**: Upgraded Redis instance, optimized key expiration
- **Common Symptoms**: HighLatency, memory
- **Differences**: CPU spike, timeout (current case specific)
- **Recommendation**: Moderately similar case. Review hypothesis path: Infrastructure? → Cache pressure? → Memory exhaustion?

### 3. [31% similar] Auth Service Errors - 2025-01-10
- **Root Cause**: DNS resolution failure for upstream API
- **Resolution**: Added DNS caching and fallback resolver
- **Common Symptoms**: error rate, errors
- **Differences**: HighLatency, CPU spike, timeout, memory leak (all current-specific)
- **Recommendation**: Partially similar case. Check category [dependency] for reference.
```

### Step 3: 复合查询（search）

```typescript
const results = knowledgeBase.search({
  text: 'connection pool timeout',           // 全文搜索（可选）
  service: 'payment-api',                     // 服务过滤（可选）
  category: 'resource-exhaustion',            // 类别过滤（可选）
  severity: 'critical',                       // 严重度过滤（可选）
  tags: ['redis', 'database'],                // 标签过滤（可选）
  dateRange: { from: '2025-01-01', to: '2025-04-05' },  // 时间范围（可选）
  limit: 10,                                   // 返回上限
});
```

**评分机制**：

| 匹配维度 | 分值 | 说明 |
|----------|------|------|
| 文本完全匹配 | +40 | searchableFields 中包含完整查询文本 |
| 关键词匹配 | +5/个（上限 30） | 每匹配一个分词 +5 分 |
| 服务名匹配 | +15 | 精确匹配服务名 |
| 类别匹配 | +10 | 根因类别一致 |
| 严重度匹配 | +5 | 严重级别一致 |
| 标签匹配 | +8/个 | 每匹配一个标签 |
| 时间范围内 | base | 不加分但在范围外直接排除 |
| 时间衰减 | × (0.3~1.0) | 6 个月内线性衰减到 30% |

**注意**：当指定了 `service` / `category` / `severity` / `tags` 中任一过滤条件时，不匹配的条目直接排除（而非扣分），确保结果精确性。

### Step 4: 统计分析与维护建议

#### 4.1 统计面板（getStats）

```typescript
const stats = knowledgeBase.getStats();
```

输出结构：

```typescript
{
  totalEntries: 42,
  entriesByCategory: { 'resource-exhaustion': 15, 'code-change': 12, 'configuration': 8, ... },
  entriesByEnvironment: { 'prod': 35, 'staging': 5, 'dev': 2 },
  entriesBySeverity: { 'critical': 8, 'major': 18, 'minor': 16 },
  entriesByMonth: { '2025-01': 5, '2025-02': 8, '2025-03': 15, '2025-04': 14 },
  topTags: [
    { tag: 'redis', count: 12 },
    { tag: 'database', count: 10 },
    { tag: 'performance', count: 8 },
    ...
  ],
  averageConfidence: 72,
  mostCommonRootCauses: [
    { cause: 'Connection pool exhausted', count: 6 },
    { cause: 'Misconfiguration after deployment', count: 4 },
    ...
  ],
  timeRange: { earliest: '2025-01-05T...', latest: '2025-04-05T...' }
}
```

#### 4.2 维护建议生成（generateMaintenanceSuggestions）

基于统计数据自动生成优先级排序的建议：

| 触发条件 | 建议优先级 | 建议内容 |
|----------|-----------|----------|
| 单类故障占比 > 30% | 🔴 High | 高频故障类别专项治理 |
| 生产环境故障占比 > 70% | 🔴 High | 加强生产环境监控预警 |
| 平均置信度 < 60%（且总数 > 5） | 🟡 Medium | 诊断置信度偏低，完善文档和演练 |
| 近 3 月故障数 / 前 N 月 < 0.3 | 🟢 Low | 近期故障率下降，利用窗口期加强回归测试 |
| 同一根因出现 ≥ 3 次 | 🟡 Medium | 重复性根因需要从根本上消除 |

**输出示例**：

```markdown
## 📊 Knowledge Base Statistics

**Total Entries**: 42 | **Date Range**: 2025-01-05 ~ 2025-04-05 | **Avg Confidence**: 72%

### By Category
| Category | Count | Ratio |
|----------|-------|-------|
| resource-exhaustion | 15 | 35.7% |
| code-change | 12 | 28.6% |
| configuration | 8 | 19.0% |
| dependency | 4 | 9.5% |
| infrastructure | 2 | 4.8% |
| data-issue | 1 | 2.4% |

### By Severity
| Severity | Count |
|----------|-------|
| critical | 8 |
| major | 18 |
| minor | 16 |

### Monthly Trend
| Month | Count |
|-------|-------|
| 2025-01 | 5 |
| 2025-02 | 8 |
| 2025-03 | 15 |
| 2025-04 | 14 |

### Top Tags
| Tag | Count |
|-----|-------|
| redis | 12 |
| database | 10 |
| performance | 8 |
| deployment | 7 |
| payment | 6 |

### Most Common Root Causes
| Root Cause | Count |
|------------|-------|
| Connection pool exhausted | 6 |
| Misconfiguration after deployment | 4 |
| Memory leak in worker process | 3 |

---

## 🛠️ Maintenance Suggestions

### 🔴 High Priority

**1. 高频故障类别: resource-exhaustion**
- 该类故障占比 36%，建议进行专项治理
- 影响 15 个条目
- 行动项:
  - 审查所有 resource-exhaustion 类历史案例的根因模式
  - 制定针对性的预防措施和监控策略
  - 考虑技术方案改进以减少此类故障发生频率

**2. 生产环境问题集中**
- 83% 的故障发生在生产环境，建议加强生产环境的监控和预警机制
- 影响 35 个条目
- 行动项:
  - 评估当前生产环境的监控覆盖率和告警阈值
  - 增加预发布环境的测试深度
  - 建立变更审批和灰度发布流程

### 🟡 Medium Priority

**3. 重复性根因: Connection pool exhausted**
- 该根因已导致 6 次故障，建议从根本上消除
- 影响 6 个条目
- 行动项:
  - 分析该根因的根本来源（可能是流程、架构或人为因素）
  - 制定长期修复计划而非临时规避
  - 添加针对性的自动化检测或防护

### 🟢 Low Priority

*(无低优先级建议)*
```

### Step 5: 持久化操作

#### 5.1 导出

```typescript
await knowledgeBase.saveToFile('./kb-backup-20260405.json');
```

- 自动创建目标目录（如不存在）
- 输出格式：JSON 数组，每个元素为一个 `KnowledgeBaseEntry`
- 写入失败时抛出含路径和原因的明确错误

#### 5.2 导入

```typescript
await knowledgeBase.loadFromFile('./kb-backup-20260405.json');
```

- **校验**：每条记录必须含有 `id`(string)、`timestamp`(string)、`incident.service`(string)、`diagnosis.rootCause`(string)、`symptoms`(object)，否则跳过并 warn
- **合并策略**：ID 已存在时执行 deep merge（数组字段去重合并），不存在时新增
- **索引重建**：导入完成后自动重建 TF-IDF 索引

### 错误处理协议

| 错误场景 | 处理策略 |
|----------|----------|
| **add() 缺少必填字段** | 抛出具体字段的错误信息，终止操作 |
| **findSimilar() symptoms 为空数组** | 抛出"症状数组不能为空"错误 |
| **search() 所有过滤条件都不匹配** | 返回空数组（合法结果，不算错误） |
| **saveToFile() 目标目录不可写** | 抛出含路径和 OS 错误信息的明确异常 |
| **loadFromFile() 文件不存在** | 抛出"File not found: {path}"错误 |
| **loadFromFile() JSON 格式无效** | 抛出"Invalid format: expected an array of entries"错误 |
| **loadFromFile() 单条记录校验失败** | 跳过该条记录（console.warn），继续处理后续记录，最终报告成功导入数量 |
| **importFromPostmortem() report 缺少 timeline/rootCause** | 抛出明确的字段缺失错误 |
| **getStats() 空知识库** | 返回全零/空结构的统计对象（合法边界情况） |
| **KB 达到 maxEntries 上限** | 仍然允许录入，但输出警告建议导出旧数据 |

---

## Output Format Guidelines

1. **表格优先**：结构化数据（假设列表、时间线、改进措施等）一律使用 Markdown 表格
2. **Emoji 指示器**：严重度用 🔴🟠🟡🟢🔵，阶段用 🔴🟡🔵🟣🟢，类别用 📝⚙️🔗🖥️💾🔥📈❓
3. **相对路径**：文件路径统一相对于项目根目录
4. **数值精度**：百分比取整，分钟数取整，浮点数保留 1 位小数
5. **时间戳格式**：统一使用 `YYYY-MM-DD HH:mm:ss`（Asia/Shanghai 时区）
6. **截断策略**：长文本在窄列中截断为 80 字符 + `...`，完整内容在详细视图中可见
7. **一致性排序**：假设按 likelihood 降序，改进措施按 priority×timeline 加权降序，时间线按 phase order + timestamp 排序
8. **页脚必备**：每份报告底部包含版本号、生成耗时、Report/Incident ID

---

## Configuration File Format

用户可在项目根目录创建 `.oncallrc.json` 进行持久化配置：

```json
{
  "collector": {
    "defaultTimeWindowHours": 24,
    "defaultLogPaths": ["./logs", "./var/log"],
    "maxLogEntries": 50,
    "includeServiceStatus": false
  },
  "diagnostician": {
    "maxHypotheses": 5,
    "minLikelihoodThreshold": 10,
    "includeLogCommands": true
  },
  "postmortem": {
    "defaultSeverity": "SEV-3",
    "outputFormat": "markdown"
  },
  "knowledgeBase": {
    "storagePath": "~/.eis/knowledge-base.json",
    "autoSave": false,
    "maxEntries": 10000,
    "similarityThreshold": 20
  },
  "report": {
    "language": "auto",
    "timezone": "Asia/Shanghai"
  }
}
```

CLI 参数始终覆盖配置文件中的同名字段。

---

## Performance Optimization

对于大规模知识库（> 500 条目）：

1. **TF-IDF 增量更新**：仅在 add/update/delete 后重建受影响的文档向量，而非全局重建
2. **搜索 early-termination**：全文搜索时一旦某条目得分超过 90 分即可提前确认为高相关结果
3. **内存管控**：向量使用稀疏存储（仅非零维度），空间复杂度 O(非零项数) 而非 O(词汇表大小)
4. **批量导入优化**：`loadFromFile` 时累积变更后一次性 rebuildIndex，而非每条都重建
5. **统计缓存**：`getStats()` 结果可短期缓存（TTL 5 分钟），避免频繁遍历全量数据

对于大体积日志目录（> 1000 个日志文件）：

1. **并发搜索**：多目录可并行搜索（建议上限 4 并发）
2. **早期截断**：达到 `maxLogEntries` 上限后立即停止搜索
3. **文件类型预筛**：扩展名白名单优先于内容扫描（`.log` > `.txt` > 其他）
4. **进度反馈**：每扫描 100 个文件输出一次进度指示

---

## Tips for Best Results

### 给用户的建议

- **告警原文粘贴效果最佳**：保留 PagerDuty/Slack 中的完整文本，包含 error code、trace ID、affected component 等
- **postmortem 及时性**：故障解决后 24 小时内完成复盘，记忆最清晰时信息质量最高
- **根因描述要具体**：「Redis 连接池在流量峰值时耗尽」远优于「服务慢了」或「可能是 Redis 的问题」
- **知识库标签规范化**：团队约定统一的标签体系（如服务名小写、环境用 prod/staging/dev），提升检索精度
- **定期巡检习惯**：每月执行一次 `/on-call kb stats`，关注高频类别和重复根因趋势

### 给 Agent 实现者的建议

- **降级优于崩溃**：任何数据源不可用都不应阻断整个流程——用默认值/空值/兜底假设替代
- **ContextCollector 是基础**：Diagnose 和 Postmortem 都依赖它的输出，确保它足够健壮
- **假设是方向不是结论**：始终在输出中强调"建议从假设 #1 开始验证"而非"根因就是 XXX"
- **TF-IDF 的局限性**：纯关键词匹配对同义词和新词不敏感，未来可考虑 embedding 向量升级
- **时间衰减的重要性**：不加衰减的检索会过度偏向旧案例，6 个月以上的案例应显著降权
- **Postmortem → KB 的自动化**：每次复盘完成后应主动提示用户导入，形成闭环
