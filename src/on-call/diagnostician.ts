import type { IncidentContext } from './context-collector.js';
import { logger } from '../shared/logger.js';

// ==================== 类型定义 ====================

export type RootCauseCategory =
  | 'code-change'
  | 'configuration'
  | 'dependency'
  | 'infrastructure'
  | 'data-issue'
  | 'resource-exhaustion'
  | 'traffic-spike'
  | 'unknown';

export interface VerificationStep {
  step: number;
  action: string;
  expectedOutcome: string;
  command?: string;
}

export interface LogCommand {
  description: string;
  command: string;
  platform: 'linux' | 'kubernetes' | 'cloud-watch' | 'generic';
}

export interface DiagnosticHypothesis {
  id: string;
  hypothesis: string;
  likelihood: number;
  category: RootCauseCategory;
  verificationSteps: VerificationStep[];
  logCommands: LogCommand[];
  supportingEvidence: string[];
  contradictingEvidence: string[];
  estimatedInvestigationTime: string;
}

export interface DiagnoseOptions {
  maxHypotheses?: number;
  minLikelihoodThreshold?: number;
  includeLogCommands?: boolean;
  knowledgeBaseId?: string;
}

export interface DiagnosticResult {
  incidentId: string;
  generatedAt: string;
  contextSummary: string;
  hypotheses: DiagnosticHypothesis[];
  meta: {
    totalHypotheses: number;
    confidenceLevel: 'high' | 'medium' | 'low';
    suggestedFirstAction: string;
  };
}

export interface Diagnostician {
  generateHypotheses(context: IncidentContext, options?: DiagnoseOptions): DiagnosticResult;
}

// ==================== 故障模式知识库 ====================

interface FailurePattern {
  category: RootCauseCategory;
  triggers: readonly string[];
  hypothesisTemplate: string;
  baseLikelihood: number;
  verificationSteps: VerificationStep[];
  logCommands: LogCommand[];
}

const FAILURE_PATTERNS: readonly FailurePattern[] = Object.freeze([
  {
    category: 'code-change',
    triggers: [
      '最近有代码变更',
      '新版本部署',
      '回滚后恢复',
      'regression',
      'commit',
      'merge',
      'PR',
      'deployment',
    ],
    hypothesisTemplate: '最近部署的变更 {change_summary} 可能引入了 {symptom_type}',
    baseLikelihood: 30,
    verificationSteps: [
      {
        step: 1,
        action: '查看最近的 Git 提交记录',
        expectedOutcome: '识别出可疑变更',
        command: 'git log --oneline -10',
      },
      {
        step: 2,
        action: '对比变更内容与报错点',
        expectedOutcome: '确认变更是否影响报错模块',
        command: 'git diff HEAD~1 -- <affected-file>',
      },
      {
        step: 3,
        action: '尝试回滚到上一版本',
        expectedOutcome: '问题是否消失',
        command: 'git revert HEAD',
      },
    ],
    logCommands: [
      {
        description: '查看最近修改的相关文件',
        command: 'git diff HEAD~1 -- <file>',
        platform: 'linux',
      },
      {
        description: '查看特定提交的详细信息',
        command: 'git show <commit-hash> --stat',
        platform: 'linux',
      },
    ],
  },
  {
    category: 'infrastructure',
    triggers: [
      '高CPU使用',
      '高内存使用',
      '响应超时',
      '连接拒绝',
      'timeout',
      'resource',
      'memory',
      'cpu',
      'disk',
      '空间不足',
    ],
    hypothesisTemplate: '{service} 可能存在资源耗尽（{resource_type}）',
    baseLikelihood: 25,
    verificationSteps: [
      {
        step: 1,
        action: '检查系统资源使用情况',
        expectedOutcome: '确认 CPU/内存/磁盘是否达到瓶颈',
        command: 'top -bn1 | head -20',
      },
      {
        step: 2,
        action: '检查磁盘空间',
        expectedOutcome: '确认磁盘是否有足够空间',
        command: 'df -h',
      },
      {
        step: 3,
        action: '检查网络连接数',
        expectedOutcome: '确认是否存在连接泄漏',
        command: 'ss -s || netstat -an | wc -l',
      },
    ],
    logCommands: [
      {
        description: '检查系统资源',
        command: 'top -bn1 | head -20',
        platform: 'linux',
      },
      {
        description: '检查磁盘空间',
        command: 'df -h',
        platform: 'linux',
      },
      {
        description: 'Kubernetes Pod 状态',
        command: 'kubectl get pods -n <namespace> -o wide',
        platform: 'kubernetes',
      },
      {
        description: 'CloudWatch 指标查询',
        command: 'aws cloudwatch get-metric-statistics --namespace AWS/EC2 --metric-name CPUUtilization --dimensions Name=InstanceId,Value=<instance-id>',
        platform: 'cloud-watch',
      },
    ],
  },
  {
    category: 'dependency',
    triggers: [
      '连接超时',
      'DNS解析失败',
      '502错误',
      '504错误',
      'connection refused',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'upstream',
      'downstream',
      'api',
      'database',
      'redis',
      'mq',
      'kafka',
    ],
    hypothesisTemplate: '外部依赖 {dependency_name} 可能不可用或响应慢',
    baseLikelihood: 20,
    verificationSteps: [
      {
        step: 1,
        action: '测试外部依赖连通性',
        expectedOutcome: '确认是否能正常连接',
        command: 'curl -v --connect-timeout 5 <url>',
      },
      {
        step: 2,
        action: '检查依赖服务健康状态',
        expectedOutcome: '获取依赖服务的健康指标',
        command: 'curl http://<service>:<port>/health',
      },
      {
        step: 3,
        action: '查看依赖服务日志',
        expectedOutcome: '定位依赖服务端的问题',
      },
    ],
    logCommands: [
      {
        description: '测试外部依赖连通性',
        command: 'curl -v --connect-timeout 5 <url>',
        platform: 'linux',
      },
      {
        description: '查看 DNS 解析情况',
        command: 'nslookup <domain> && dig <domain>',
        platform: 'linux',
      },
      {
        description: 'Kubernetes Service 状态',
        command: 'kubectl get svc -n <namespace>',
        platform: 'kubernetes',
      },
    ],
  },
  {
    category: 'configuration',
    triggers: [
      '配置错误',
      'config',
      '环境变量',
      'env',
      'setting',
      'property',
      'yaml',
      'json 配置',
      '.env',
      '配置文件',
    ],
    hypothesisTemplate: '配置项 {config_item} 可能设置不正确或缺失',
    baseLikelihood: 18,
    verificationSteps: [
      {
        step: 1,
        action: '检查当前生效的配置',
        expectedOutcome: '确认配置值是否符合预期',
        command: 'env | grep <config-key> || cat config/*.yaml',
      },
      {
        step: 2,
        action: '对比配置与文档',
        expectedOutcome: '确认配置是否符合官方要求',
      },
      {
        step: 3,
        action: '检查配置变更历史',
        expectedOutcome: '找到最近修改配置的时间和人员',
        command: 'git log -p -- config/',
      },
    ],
    logCommands: [
      {
        description: '查看环境变量',
        command: 'env | sort | grep -i <keyword>',
        platform: 'linux',
      },
      {
        description: '查看 ConfigMap',
        command: 'kubectl get configmap -n <namespace> -o yaml',
        platform: 'kubernetes',
      },
    ],
  },
  {
    category: 'resource-exhaustion',
    triggers: [
      '连接池耗尽',
      '连接数过多',
      'too many connections',
      'pool exhausted',
      'thread pool',
      '连接超时',
      '拒绝连接',
      'leak',
    ],
    hypothesisTemplate: '连接池或线程池可能已耗尽（{resource_type}）',
    baseLikelihood: 22,
    verificationSteps: [
      {
        step: 1,
        action: '检查当前连接数',
        expectedOutcome: '确认是否接近上限',
        command: 'netstat -an | grep ESTABLISHED | wc -l',
      },
      {
        step: 2,
        action: '检查连接池配置',
        expectedOutcome: '确认最大连接数设置是否合理',
      },
      {
        step: 3,
        action: '检查是否存在连接泄漏',
        expectedOutcome: '确认连接是否正确释放',
      },
    ],
    logCommands: [
      {
        description: '查看当前网络连接状态',
        command: 'netstat -tnp | grep <pid> | head -50',
        platform: 'linux',
      },
      {
        description: 'Kubernetes Pod 连接数',
        command: 'kubectl exec -n <namespace> <pod> -- netstat -an | grep ESTABLISHED | wc -l',
        platform: 'kubernetes',
      },
    ],
  },
  {
    category: 'traffic-spike',
    triggers: [
      '流量突增',
      'QPS 过高',
      '请求量激增',
      'traffic spike',
      'load balancer',
      '限流',
      'throttle',
      'rate limit',
    ],
    hypothesisTemplate: '流量可能突然激增，超出系统承载能力',
    baseLikelihood: 15,
    verificationSteps: [
      {
        step: 1,
        action: '检查 QPS 和延迟指标',
        expectedOutcome: '确认请求量是否异常增长',
      },
      {
        step: 2,
        action: '检查限流和熔断状态',
        expectedOutcome: '确认保护机制是否触发',
      },
      {
        step: 3,
        action: '分析请求来源分布',
        expectedOutcome: '识别是否为异常流量或攻击',
      },
    ],
    logCommands: [
      {
        description: '实时 QPS 统计',
        command: "tail -f access.log | awk '{print $4}' | uniq -c",
        platform: 'linux',
      },
      {
        description: 'Kubernetes HPA 状态',
        command: 'kubectl get hpa -n <namespace>',
        platform: 'kubernetes',
      },
    ],
  },
  {
    category: 'data-issue',
    triggers: [
      '数据不一致',
      '数据迁移',
      '数据损坏',
      'corruption',
      'migration',
      'sync',
      'replication lag',
      '主从延迟',
    ],
    hypothesisTemplate: '可能存在数据问题（{issue_type}），导致服务行为异常',
    baseLikelihood: 12,
    verificationSteps: [
      {
        step: 1,
        action: '检查数据一致性校验结果',
        expectedOutcome: '确认数据是否完整且一致',
      },
      {
        step: 2,
        action: '检查数据库复制延迟',
        expectedOutcome: '确认主从同步是否正常',
        command: 'SHOW SLAVE STATUS\\G',
      },
      {
        step: 3,
        action: '检查最近的数据迁移任务',
        expectedOutcome: '确认迁移是否成功完成',
      },
    ],
    logCommands: [
      {
        description: 'MySQL 主从状态',
        command: 'mysql -e "SHOW SLAVE STATUS\\G"',
        platform: 'linux',
      },
      {
        description: 'Redis 集群状态',
        command: 'redis-cli cluster info',
        platform: 'linux',
      },
    ],
  },
]);

const CATEGORY_LABELS: Record<RootCauseCategory, string> = {
  'code-change': '📝 代码变更',
  'configuration': '⚙️ 配置问题',
  'dependency': '🔗 第三方依赖',
  'infrastructure': '🖥️ 基础设施',
  'data-issue': '💾 数据问题',
  'resource-exhaustion': '🔥 资源耗尽',
  'traffic-spike': '📈 流量突增',
  'unknown': '❓ 未知原因',
};

const INVESTIGATION_TIME_ESTIMATES: Record<RootCauseCategory, string> = {
  'code-change': '15-30 分钟',
  'configuration': '10-20 分钟',
  'dependency': '20-40 分钟',
  'infrastructure': '30-60 分钟',
  'data-issue': '45-90 分钟',
  'resource-exhaustion': '20-40 分钟',
  'traffic-spike': '30-60 分钟',
  'unknown': '60+ 分钟',
};

// ==================== 似然度调整权重 ====================
// 启发式权重值，用于在基础似然度（baseLikelihood）上叠加上下文信号
// 这些值基于故障诊断领域的经验设定，反映不同信号对根因假设的可信度贡献

/**
 * 每个匹配触发词的似然度加成值
 *
 * 公式：contextBoost = min(matchScore × CONTEXT_BOOST_PER_TRIGGER, CONTEXT_BOOST_MAX)
 * - matchScore 为触发的关键词数量
 * - 上限为 CONTEXT_BOOST_MAX（20），防止单一因素过度主导排序
 *
 * 设定为 5 的原因：
 * 单个关键词匹配提供中等强度的证据支持，多个关键词同时匹配时产生累积效应，
 * 符合"多重独立证据增强可信度"的诊断推理原则。
 */
const CONTEXT_BOOST_PER_TRIGGER = 5;

/**
 * 上下文加成的上限阈值
 *
 * 防止因大量关键词匹配导致似然度虚高，确保其他因素（如严重度、时效性）仍能发挥作用。
 * 20 分约占 baseLikelihood 范围 (12-30) 的 66%-167%，提供显著的但非压倒性的影响。
 */
const CONTEXT_BOOST_MAX = 20;

/**
 * critical 级别告警的额外似然度加成
 *
 * critical 级别通常意味着服务完全不可用或数据丢失风险，
 * 这类告警与代码变更、资源耗尽等根因高度相关。
 *
 * 设定为 10 的原因：critical 告警应显著提升相关假设的排名优先级，
 * 确保运维人员优先排查最危险的场景。
 */
const SEVERITY_CRITICAL_BOOST = 10;

/**
 * warning 级别告警的额外似然度加成
 *
 * warning 级别表示潜在问题或性能退化，严重程度低于 critical。
 * 设为 CRITICAL_BOOST 的一半（5），体现等级差异。
 */
const SEVERITY_WARNING_BOOST = 5;

/**
 * 存在近期提交记录时的似然度加成（仅对 code-change 类别生效）
 *
 * 当 Git 上下文中存在近期提交且当前模式为 code-change 时施加此加成，
 * 因为"最近有代码变更"是代码引入故障的最强关联信号之一。
 *
 * 设定为 10 的原因：与 SEVERITY_CRITICAL_BOOST 相同量级，
 * 反映"时间邻近性"（Temporal Proximity）在故障归因中的核心地位。
 * Google SRE 书籍中将"近期变更"列为首要排查方向。
 */
const RECENCY_BOOST = 10;

// ==================== 工具函数 ====================

function generateIncidentId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `INC-${timestamp}-${random}`.toUpperCase();
}

function generateHypothesisId(): string {
  return `HYP-${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`.toUpperCase();
}

function calculateTriggerMatchScore(triggers: readonly string[], contextText: string): number {
  let matchCount = 0;

  for (const trigger of triggers) {
    if (contextText.toLowerCase().includes(trigger.toLowerCase())) {
      matchCount++;
    }
  }

  return matchCount;
}

function buildContextSearchText(context: IncidentContext): string {
  const parts: string[] = [];

  parts.push(context.alert.message);
  parts.push(context.alert.service);

  if (context.alert.source) {
    parts.push(context.alert.source);
  }

  for (const commit of context.gitContext.recentCommits) {
    parts.push(commit.message);
  }

  for (const log of context.logContext.errorLogs) {
    parts.push(log.content);
  }

  for (const keyword of context.logContext.keywordsUsed) {
    parts.push(keyword);
  }

  if (context.alert.labels) {
    parts.push(...Object.values(context.alert.labels));
  }

  return parts.join(' ').toLowerCase();
}

function extractServiceName(context: IncidentContext): string {
  return context.alert.service ?? '未知服务';
}

function inferSymptomType(context: IncidentContext): string {
  const message = context.alert.message.toLowerCase();

  if (message.includes('timeout') || message.includes('超时')) return '超时问题';
  if (message.includes('error') || message.includes('错误')) return '错误响应';
  if (message.includes('slow') || message.includes('慢') || message.includes('latency')) return '性能下降';
  if (message.includes('crash') || message.includes('崩溃')) return '服务崩溃';
  if (message.includes('unavailable') || message.includes('不可用')) return '服务不可用';

  return '异常行为';
}

function extractChangeSummary(context: IncidentContext): string {
  if (context.gitContext.recentCommits.length === 0) {
    return '无近期变更';
  }

  const summaries = context.gitContext.recentCommits
    .slice(0, 3)
    .map((commit) => `${commit.hash}: ${commit.message}`)
    .join('; ');

  return summaries.length > 100 ? `${summaries.substring(0, 100)}...` : summaries;
}

function inferResourceType(context: IncidentContext): string {
  const message = context.alert.message.toLowerCase();

  if (message.includes('memory') || message.includes('内存') || message.includes('oom')) return '内存';
  if (message.includes('cpu') || message.includes('处理器')) return 'CPU';
  if (message.includes('disk') || message.includes('磁盘') || message.includes('space')) return '磁盘空间';
  if (message.includes('connection') || message.includes('连接')) return '连接数';

  return '未明确';
}

function inferDependencyName(context: IncidentContext): string {
  const message = context.alert.message.toLowerCase();

  if (message.includes('mysql') || message.includes('database') || message.includes('db')) return '数据库';
  if (message.includes('redis') || message.includes('cache')) return 'Redis 缓存';
  if (message.includes('kafka') || message.includes('mq') || message.includes('queue')) return '消息队列';
  if (message.includes('api') || message.includes('http')) return 'API 服务';

  return '外部服务';
}

function inferConfigItem(context: IncidentContext): string {
  const keywords = context.logContext.keywordsUsed;

  if (keywords.some((k) => k.includes('url') || k.includes('host') || k.includes('endpoint'))) return '连接地址';
  if (keywords.some((k) => k.includes('timeout'))) return '超时时间';
  if (keywords.some((k) => k.includes('pool') || k.includes('max'))) return '资源限制参数';

  return '关键配置项';
}

function inferDataIssueType(context: IncidentContext): string {
  const message = context.alert.message.toLowerCase();

  if (message.includes('migration') || message.includes('迁移')) return '数据迁移';
  if (message.includes('sync') || message.includes('同步')) return '数据同步';
  if (message.includes('replication') || message.includes('复制')) return '主从复制';
  if (message.includes('corruption') || message.includes('损坏')) return '数据损坏';

  return '数据一致性问题';
}

function fillTemplate(template: string, context: IncidentContext): string {
  return template
    .replace('{service}', extractServiceName(context))
    .replace('{symptom_type}', inferSymptomType(context))
    .replace('{change_summary}', extractChangeSummary(context))
    .replace('{resource_type}', inferResourceType(context))
    .replace('{dependency_name}', inferDependencyName(context))
    .replace('{config_item}', inferConfigItem(context))
    .replace('{issue_type}', inferDataIssueType(context));
}

function collectSupportingEvidence(pattern: FailurePattern, context: IncidentContext): string[] {
  const evidence: string[] = [];
  const contextText = buildContextSearchText(context);

  for (const trigger of pattern.triggers) {
    if (contextText.includes(trigger.toLowerCase())) {
      evidence.push(`检测到关键词匹配: "${trigger}"`);
    }
  }

  if (pattern.category === 'code-change' && context.gitContext.recentCommits.length > 0) {
    evidence.push(`发现 ${context.gitContext.recentCommits.length} 次近期提交`);
  }

  if (pattern.category === 'infrastructure' && context.serviceStatus?.recentErrors != null) {
    if (context.serviceStatus.recentErrors > 10) {
      evidence.push(`服务近期错误数偏高 (${context.serviceStatus.recentErrors})`);
    }
  }

  if (pattern.category !== 'unknown' && context.logContext.errorLogs.length > 0) {
    evidence.push(`发现 ${context.logContext.errorLogs.length} 条相关错误日志`);
  }

  return evidence;
}

function collectContradictingEvidence(pattern: FailurePattern, context: IncidentContext): string[] {
  const evidence: string[] = [];

  if (pattern.category === 'code-change' && context.gitContext.recentCommits.length === 0) {
    evidence.push('未发现近期代码变更');
  }

  if (pattern.category === 'dependency' && !buildContextSearchText(context).includes('timeout')) {
    evidence.push('告警信息中未包含明显的依赖超时特征');
  }

  if (pattern.category === 'traffic-spike' && context.alert.severity !== 'critical') {
    evidence.push('告警级别非 critical，可能不是大规模流量问题');
  }

  return evidence;
}

// ==================== 假设排序算法 ====================

interface RawHypothesis {
  pattern: FailurePattern;
  matchScore: number;
  adjustedLikelihood: number;
}

function rankHypotheses(
  rawHypotheses: RawHypothesis[],
  context: IncidentContext,
  maxCount: number,
  minThreshold: number,
): DiagnosticHypothesis[] {
  const scored = rawHypotheses
    .filter((h) => h.adjustedLikelihood >= minThreshold)
    .sort((a, b) => b.adjustedLikelihood - a.adjustedLikelihood)
    .slice(0, maxCount);

  return scored.map((raw) => {
    const supportingEvidence = collectSupportingEvidence(raw.pattern, context);
    const contradictingEvidence = collectContradictingEvidence(raw.pattern, context);

    return {
      id: generateHypothesisId(),
      hypothesis: fillTemplate(raw.pattern.hypothesisTemplate, context),
      likelihood: Math.min(100, Math.round(raw.adjustedLikelihood)),
      category: raw.pattern.category,
      verificationSteps: raw.pattern.verificationSteps,
      logCommands: raw.pattern.logCommands,
      supportingEvidence,
      contradictingEvidence,
      estimatedInvestigationTime: INVESTIGATION_TIME_ESTIMATES[raw.pattern.category],
    };
  });
}

function calculateOverallConfidence(hypotheses: DiagnosticHypothesis[]): 'high' | 'medium' | 'low' {
  if (hypotheses.length === 0) return 'low';

  const topLikelihood = hypotheses[0]?.likelihood ?? 0;
  const avgLikelihood = hypotheses.reduce((sum, h) => sum + h.likelihood, 0) / hypotheses.length;

  if (topLikelihood >= 60 && avgLikelihood >= 40) return 'high';
  if (topLikelihood >= 40 && avgLikelihood >= 25) return 'medium';
  return 'low';
}

function generateSuggestedFirstAction(hypotheses: DiagnosticHypothesis[]): string {
  if (hypotheses.length === 0) {
    return '建议先收集更多上下文信息，再进行根因分析';
  }

  const topHypothesis = hypotheses[0];
  if (!topHypothesis) {
    return '建议先收集更多上下文信息，再进行根因分析';
  }

  const firstStep = topHypothesis.verificationSteps[0];

  if (firstStep?.command) {
    return `[${CATEGORY_LABELS[topHypothesis.category]}] ${firstStep.action} (命令: ${firstStep.command})`;
  }

  return `[${CATEGORY_LABELS[topHypothesis.category]}] ${firstStep?.action ?? '请按排查步骤逐一验证假设'}`;
}

// ==================== 主诊断器类 ====================

class DefaultDiagnostician implements Diagnostician {
  generateHypotheses(context: IncidentContext, options?: DiagnoseOptions): DiagnosticResult {
    if (!context || typeof context !== 'object') {
      throw new Error('[Diagnostician] Invalid context: must be a non-null IncidentContext object');
    }

    const opts = {
      maxHypotheses: 5,
      minLikelihoodThreshold: 10,
      includeLogCommands: true,
      ...options,
    };

    console.log(`[Diagnostician] Generating hypotheses for alert: ${context.alert.service}`);

    const contextText = buildContextSearchText(context);

    const rawHypotheses: RawHypothesis[] = FAILURE_PATTERNS.map((pattern) => {
      const matchScore = calculateTriggerMatchScore(pattern.triggers, contextText);

      const contextBoost = matchScore > 0 ? Math.min(matchScore * CONTEXT_BOOST_PER_TRIGGER, CONTEXT_BOOST_MAX) : 0;
      const severityBoost = context.alert.severity === 'critical' ? SEVERITY_CRITICAL_BOOST : context.alert.severity === 'warning' ? SEVERITY_WARNING_BOOST : 0;
      const recencyBoost = context.gitContext.recentCommits.length > 0 && pattern.category === 'code-change' ? RECENCY_BOOST : 0;

      const adjustedLikelihood = pattern.baseLikelihood + contextBoost + severityBoost + recencyBoost;

      return {
        pattern,
        matchScore,
        adjustedLikelihood: Math.min(95, Math.max(5, adjustedLikelihood)),
      };
    });

    const rankedHypotheses = rankHypotheses(
      rawHypotheses,
      context,
      opts.maxHypotheses,
      opts.minLikelihoodThreshold,
    );

    if (!opts.includeLogCommands) {
      for (const hypothesis of rankedHypotheses) {
        hypothesis.logCommands = [];
      }
    }

    const result: DiagnosticResult = {
      incidentId: generateIncidentId(),
      generatedAt: new Date().toISOString(),
      contextSummary: context.summary,
      hypotheses: rankedHypotheses,
      meta: {
        totalHypotheses: rankedHypotheses.length,
        confidenceLevel: calculateOverallConfidence(rankedHypotheses),
        suggestedFirstAction: generateSuggestedFirstAction(rankedHypotheses),
      },
    };

    logger.info(`Generated ${result.meta.totalHypotheses} hypotheses (confidence: ${result.meta.confidenceLevel})`);

    return result;
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建故障诊断器实例
 *
 * 基于内置的故障模式知识库（8 大类：代码变更、基础设施、依赖、配置、
 * 资源耗尽、流量突增、数据问题、未知），对故障上下文进行根因假设生成。
 * 每个假设包含：似然度评分、分类、验证步骤（含具体命令）、支撑/矛盾证据、
 * 预估排查时间。假设按似然度降序排列，并给出首选排查建议。
 *
 * @returns 诊断器实例，提供 generateHypotheses 方法
 * @example
 * ```ts
 * const diagnostician = createDiagnostician();
 *
 * const result = diagnostician.generateHypotheses(incidentContext, {
 *   maxHypotheses: 5,
 *   minLikelihoodThreshold: 10,
 *   includeLogCommands: true,
 * });
 *
 * console.log(result.incidentId); // 唯一事故 ID (INC-xxx)
 * console.log(result.meta.confidenceLevel); // 'high' | 'medium' | 'low'
 * console.log(result.meta.suggestedFirstAction); // 首选操作建议
 *
 * result.hypotheses.forEach((h, i) => {
 *   console.log(`#${i + 1} [${h.likelihood}%] ${h.hypothesis}`);
 *   console.log(`   类别: ${h.category}`);
 *   console.log(`   验证步骤: ${h.verificationSteps.length} 步`);
 * });
 * ```
 */
export function createDiagnostician(): Diagnostician {
  return new DefaultDiagnostician();
}
