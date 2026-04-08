import type { IncidentContext } from './context-collector.js';
import type { DiagnosticResult } from './diagnostician.js';

// ==================== 类型定义 ====================

export interface ResolutionInfo {
  resolvedAt: string;
  rootCause: string;
  resolution: string;
  resolver: string;
  downtimeMinutes: number;
  usersAffected?: number;
  severity: 'SEV-1' | 'SEV-2' | 'SEV-3' | 'SEV-4' | 'SEV-5';
}

export interface TimelineEvent {
  phase: 'detection' | 'response' | 'investigation' | 'mitigation' | 'resolution';
  timestamp: string;
  description: string;
  actor?: string;
  evidence?: string;
}

export interface ImprovementPlan {
  id: string;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  timeline: 'immediate' | '1-week' | '1-month' | 'quarter';
  category: 'process' | 'tooling' | 'monitoring' | 'training' | 'architecture';
  title: string;
  description: string;
  owner?: string;
  status: 'open' | 'in-progress' | 'done';
}

export interface Lesson {
  category: 'what-went-well' | 'what-could-improve' | 'surprise' | 'action-item';
  content: string;
  actionItem?: string;
}

export interface PostmortemReport {
  reportId: string;
  generatedAt: string;
  metadata: {
    title: string;
    service: string;
    severity: string;
    date: string;
    duration: string;
    participants: string[];
  };
  timeline: TimelineEvent[];
  rootCauseAnalysis: {
    confirmedRootCause: string;
    contributingFactors: string[];
    detectionMethod: string;
  };
  impact: {
    userFacing: boolean;
    usersAffected: number;
    revenueImpact?: string;
    dataLoss?: boolean;
    slaBreach?: boolean;
  };
  improvements: ImprovementPlan[];
  lessonsLearned: Lesson[];
  stats: {
    mttr: number;
    mtti: number;
    detectionToResolution: number;
  };
}

export interface PostmortemOptions {
  diagnosticResult?: DiagnosticResult;
  includeTemplate?: boolean;
  outputFormat?: 'markdown' | 'json';
  customSections?: Partial<PostmortemReport>;
}

export interface PostmortemGenerator {
  generate(context: IncidentContext, resolution: ResolutionInfo, options?: PostmortemOptions): PostmortemReport;
  renderMarkdown(report: PostmortemReport): string;
  renderJson(report: PostmortemReport): string;
}

// ==================== 常量配置 ====================

const SEVERITY_CONFIG: Record<string, { label: string; color: string; icon: string }> = {
  'SEV-1': { label: 'Critical', color: '#DC2626', icon: '🔴' },
  'SEV-2': { label: 'Major', color: '#EA580C', icon: '🟠' },
  'SEV-3': { label: 'Minor', color: '#D97706', icon: '🟡' },
  'SEV-4': { label: 'Low', color: '#65A30D', icon: '🟢' },
  'SEV-5': { label: 'Info', color: '#3B82F6', icon: '🔵' },
};

const PHASE_CONFIG: Record<TimelineEvent['phase'], { icon: string; label: string; order: number }> = {
  detection: { icon: '🔴', label: 'Detection', order: 1 },
  response: { icon: '🟡', label: 'Response', order: 2 },
  investigation: { icon: '🔵', label: 'Investigation', order: 3 },
  mitigation: { icon: '🟣', label: 'Mitigation', order: 4 },
  resolution: { icon: '🟢', label: 'Resolution', order: 5 },
};

const PRIORITY_WEIGHTS: Record<ImprovementPlan['priority'], number> = {
  P0: 100,
  P1: 75,
  P2: 50,
  P3: 25,
};

const TIMELINE_WEIGHTS: Record<ImprovementPlan['timeline'], number> = {
  immediate: 100,
  '1-week': 75,
  '1-month': 50,
  quarter: 25,
};

const CATEGORY_LABELS: Record<ImprovementPlan['category'], string> = {
  process: '流程改进',
  tooling: '工具建设',
  monitoring: '监控增强',
  training: '培训提升',
  architecture: '架构优化',
};

const LESSON_CATEGORY_LABELS: Record<Lesson['category'], { emoji: string; title: string }> = {
  'what-went-well': { emoji: '😊', title: 'What Went Well' },
  'what-could-improve': { emoji: '🤔', title: 'What Could Improve' },
  surprise: { emoji: '😲', title: 'Surprises' },
  'action-item': { emoji: '✅', title: 'Action Items' },
};

// ==================== 工具函数 ====================

function generateReportId(): string {
  const timestamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const random = Math.random().toString(36).substring(2, 8).toUpperCase();
  return `PM-${timestamp}-${random}`;
}

function generateImprovementId(): string {
  return `IMP-${Date.now().toString(36).slice(-4)}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;
}

function validateResolutionInfo(resolution: ResolutionInfo): void {
  if (!resolution || typeof resolution !== 'object') {
    throw new Error('[PostmortemGenerator] Invalid resolution: must be a non-null object');
  }

  if (!resolution.resolvedAt || typeof resolution.resolvedAt !== 'string') {
    throw new Error('[PostmortemGenerator] Invalid resolution.resolvedAt: must be a valid ISO timestamp');
  }

  if (!resolution.rootCause || typeof resolution.rootCause !== 'string') {
    throw new Error('[PostmortemGenerator] Invalid resolution.rootCause: must be a non-empty string');
  }

  if (!resolution.resolution || typeof resolution.resolution !== 'string') {
    throw new Error('[PostmortemGenerator] Invalid resolution.resolution: must be a non-empty string');
  }

  if (!resolution.resolver || typeof resolution.resolver !== 'string') {
    throw new Error('[PostmortemGenerator] Invalid resolution.resolver: must be a non-empty string');
  }

  if (typeof resolution.downtimeMinutes !== 'number' || resolution.downtimeMinutes < 0) {
    throw new Error('[PostmortemGenerator] Invalid resolution.downtimeMinutes: must be a non-negative number');
  }

  if (!['SEV-1', 'SEV-2', 'SEV-3', 'SEV-4', 'SEV-5'].includes(resolution.severity)) {
    throw new Error(`[PostmortemGenerator] Invalid resolution.severity: ${resolution.severity}`);
  }
}

function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;

  if (hours < 24) {
    return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
  }

  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;

  return `${days}d ${remainingHours}h`;
}

function parseTimestamp(timestamp: string): Date {
  try {
    return new Date(timestamp);
  } catch {
    return new Date();
  }
}

function calculateTimeDiff(startStr: string, endStr: string): number {
  const start = parseTimestamp(startStr);
  const end = parseTimestamp(endStr);

  return Math.round((end.getTime() - start.getTime()) / 60000);
}

// ==================== 时间线生成 ====================

function buildTimeline(
  context: IncidentContext,
  resolution: ResolutionInfo,
  diagnosticResult?: DiagnosticResult,
): TimelineEvent[] {
  const timeline: TimelineEvent[] = [];

  const alertTimestamp = context.alert.timestamp ?? context.collectionTime;

  timeline.push({
    phase: 'detection',
    timestamp: alertTimestamp,
    description: `告警触发: [${context.alert.severity.toUpperCase()}] ${context.alert.service} - ${context.alert.message}`,
    actor: context.alert.source ?? 'Monitoring System',
    evidence: context.alert.labels ? JSON.stringify(context.alert.labels) : undefined,
  });

  const collectionDelay = calculateTimeDiff(alertTimestamp, context.collectionTime);

  timeline.push({
    phase: 'response',
    timestamp: context.collectionTime,
    description: `On-Call Assistant 开始收集故障上下文 (${collectionDelay}min 后响应)`,
    actor: 'On-Call Assistant',
  });

  if (context.gitContext.recentCommits.length > 0) {
    const latestCommit = context.gitContext.recentCommits[0];
    if (latestCommit) {
      timeline.push({
        phase: 'investigation',
        timestamp: latestCommit.timestamp,
        description: `发现最近代码变更: ${latestCommit.hash} by ${latestCommit.author}`,
        actor: latestCommit.author,
        evidence: latestCommit.filesChanged.length > 0
          ? `影响文件: ${latestCommit.filesChanged.slice(0, 3).join(', ')}${latestCommit.filesChanged.length > 3 ? '...' : ''}`
          : undefined,
      });
    }
  }

  if (context.logContext.errorLogs.length > 0) {
    const firstErrorLog = context.logContext.errorLogs[0];
    if (firstErrorLog) {
      timeline.push({
        phase: 'investigation',
        timestamp: firstErrorLog.timestamp,
        description: `定位到错误日志: [${firstErrorLog.level.toUpperCase()}] ${firstErrorLog.file}:${firstErrorLog.line}`,
        evidence: firstErrorLog.content.substring(0, 200),
      });
    }
  }

  if (diagnosticResult?.meta.suggestedFirstAction) {
    timeline.push({
      phase: 'investigation',
      timestamp: diagnosticResult.generatedAt,
      description: `诊断引擎生成假设: ${diagnosticResult.meta.totalHypotheses} 个可能根因`,
      actor: 'Diagnostician',
      evidence: `置信度: ${diagnosticResult.meta.confidenceLevel}, 首选操作: ${diagnosticResult.meta.suggestedFirstAction}`,
    });
  }

  if (context.serviceStatus && !context.serviceStatus.isRunning) {
    timeline.push({
      phase: 'mitigation',
      timestamp: resolution.resolvedAt,
      description: '服务已停止，执行恢复操作',
      actor: resolution.resolver,
    });
  } else {
    timeline.push({
      phase: 'mitigation',
      timestamp: resolution.resolvedAt,
      description: `实施修复方案: ${resolution.resolution.substring(0, 100)}${resolution.resolution.length > 100 ? '...' : ''}`,
      actor: resolution.resolver,
    });
  }

  timeline.push({
    phase: 'resolution',
    timestamp: resolution.resolvedAt,
    description: `服务恢复正常，确认根因: ${resolution.rootCause.substring(0, 100)}${resolution.rootCause.length > 100 ? '...' : ''}`,
    actor: resolution.resolver,
    evidence: `总停机时间: ${formatDuration(resolution.downtimeMinutes)}, 处理人: ${resolution.resolver}`,
  });

  return timeline.sort((a, b) => {
    const aOrder = PHASE_CONFIG[a.phase].order;
    const bOrder = PHASE_CONFIG[b.phase].order;

    if (aOrder !== bOrder) return aOrder - bOrder;

    return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
  });
}

// ==================== 根因分析生成 ====================

function buildRootCauseAnalysis(
  resolution: ResolutionInfo,
  context: IncidentContext,
  diagnosticResult?: DiagnosticResult,
): PostmortemReport['rootCauseAnalysis'] {
  const contributingFactors: string[] = [];

  if (context.gitContext.recentCommits.length > 0) {
    contributingFactors.push(`近期有 ${context.gitContext.recentCommits.length} 次代码提交，可能引入变更`);
  }

  if (context.logContext.errorLogs.length > 10) {
    contributingFactors.push('错误日志数量较多，可能存在系统性问题');
  }

  if (context.alert.severity === 'critical') {
    contributingFactors.push('告警级别为 critical，说明问题影响范围较大');
  }

  if (diagnosticResult?.hypotheses && diagnosticResult.hypotheses.length > 0) {
    const topHypothesis = diagnosticResult.hypotheses[0];

    if (topHypothesis && topHypothesis.supportingEvidence.length > 0) {
      contributingFactors.push(...topHypothesis.supportingEvidence.slice(0, 2));
    }
  }

  let detectionMethod = '监控系统自动检测到异常并触发告警';

  if (context.alert.source) {
    detectionMethod += ` (来源: ${context.alert.source})`;
  }

  if (context.logContext.keywordsUsed.length > 0) {
    detectionMethod += `，通过关键词匹配: ${context.logContext.keywordsUsed.slice(0, 3).join(', ')}`;
  }

  return {
    confirmedRootCause: resolution.rootCause,
    contributingFactors: contributingFactors.length > 0 ? contributingFactors : ['待进一步分析'],
    detectionMethod,
  };
}

// ==================== 影响评估生成 ====================

function buildImpact(resolution: ResolutionInfo): PostmortemReport['impact'] {
  const isUserFacing = resolution.severity === 'SEV-1' || resolution.severity === 'SEV-2';

  return {
    userFacing: isUserFacing,
    usersAffected: resolution.usersAffected ?? 0,
    slaBreach: resolution.downtimeMinutes > (isUserFacing ? 15 : 60),
    dataLoss: false,
  };
}

// ==================== 改进措施生成 ====================

function generateImprovements(
  context: IncidentContext,
  resolution: ResolutionInfo,
  diagnosticResult?: DiagnosticResult,
): ImprovementPlan[] {
  const improvements: ImprovementPlan[] = [];

  if (context.logContext.errorLogs.length === 0 && !context.logContext.keywordsUsed.includes('error')) {
    improvements.push({
      id: generateImprovementId(),
      priority: 'P1',
      timeline: 'immediate',
      category: 'monitoring',
      title: '完善日志采集与关键词匹配规则',
      description: '当前无法从日志中获取有效错误信息，需要优化日志格式和采集策略，确保关键错误能被及时捕获。',
      status: 'open',
    });
  }

  if (context.gitContext.lastDeployment && context.gitContext.recentCommits.length > 5) {
    improvements.push({
      id: generateImprovementId(),
      priority: 'P1',
      timeline: '1-week',
      category: 'process',
      title: '加强部署变更审核流程',
      description: `最近部署包含大量变更 (${context.gitContext.recentCommits.length} 次提交)，建议增加变更评审和灰度发布机制。`,
      status: 'open',
    });
  }

  if (resolution.downtimeMinutes > 30) {
    improvements.push({
      id: generateImprovementId(),
      priority: resolution.downtimeMinutes > 60 ? 'P0' : 'P1',
      timeline: '1-month',
      category: 'tooling',
      title: '缩短 MTTR 的自动化工具建设',
      description: `本次故障 MTTR 为 ${resolution.downtimeMinutes} 分钟，超过目标值。建议开发自动化回滚、一键修复等工具以缩短恢复时间。`,
      status: 'open',
    });
  }

  if (diagnosticResult?.meta.confidenceLevel === 'low') {
    improvements.push({
      id: generateImprovementId(),
      priority: 'P2',
      timeline: 'quarter',
      category: 'training',
      title: '建立故障模式知识库',
      description: '诊断引擎置信度较低，说明缺乏历史故障数据积累。建议建立故障案例库，持续丰富知识库以提高未来诊断准确性。',
      status: 'open',
    });
  }

  if (context.alert.severity === 'critical' && resolution.downtimeMinutes > 15) {
    improvements.push({
      id: generateImprovementId(),
      priority: 'P0',
      timeline: 'immediate',
      category: 'architecture',
      title: '评估服务容错和降级能力',
      description: 'Critical 级别故障导致较长停机时间，需要评估当前服务的熔断、限流、降级机制是否完善，确保单点故障不会导致整体不可用。',
      status: 'open',
    });
  }

  if (context.serviceStatus?.recentErrors != null && context.serviceStatus.recentErrors > 50) {
    improvements.push({
      id: generateImprovementId(),
      priority: 'P1',
      timeline: '1-week',
      category: 'monitoring',
      title: '优化监控告警阈值',
      description: '服务在故障前已有较高的错误率累积，说明现有告警阈值可能不够敏感，需要调整提前预警。',

      status: 'open',
    });
  }

  if (improvements.length === 0) {
    improvements.push({
      id: generateImprovementId(),
      priority: 'P3',
      timeline: 'quarter',
      category: 'process',
      title: '定期复盘 On-Call 流程',
      description: '建议每季度对 On-Call 响应流程进行一次复盘，持续优化团队协作效率。',
      status: 'open',
    });
  }

  return improvements.sort((a, b) => {
    const aScore = PRIORITY_WEIGHTS[a.priority] * TIMELINE_WEIGHTS[a.timeline];
    const bScore = PRIORITY_WEIGHTS[b.priority] * TIMELINE_WEIGHTS[b.timeline];

    return bScore - aScore;
  });
}

// ==================== 经验教训提取 ====================

function extractLessons(
  context: IncidentContext,
  resolution: ResolutionInfo,
  diagnosticResult?: DiagnosticResult,
): Lesson[] {
  const lessons: Lesson[] = [];

  lessons.push({
    category: 'what-went-well',
    content: diagnosticResult
      ? `诊断引擎在 ${calculateTimeDiff(context.alert.timestamp ?? context.collectionTime, diagnosticResult.generatedAt)} 分钟内生成了 ${diagnosticResult.meta.totalHypotheses} 个可能的根因假设`
      : '快速响应了告警并及时收集了相关上下文信息',
  });

  if (resolution.downtimeMinutes < 30) {
    lessons.push({
      category: 'what-went-well',
      content: `故障恢复较快 (MTTR: ${resolution.downtimeMinutes}分钟)，说明应急响应流程有效`,
    });
  }

  if (context.logContext.errorLogs.length === 0) {
    lessons.push({
      category: 'what-could-improve',
      content: '未能从日志中提取到有用的错误信息，需要改善日志规范或采集策略',
      actionItem: '审查并标准化各服务的日志输出格式，确保关键错误可被自动识别',
    });
  }

  if (context.gitContext.recentCommits.length > 10) {
    lessons.push({
      category: 'what-could-improve',
      content: `单次部署包含过多变更 (${context.gitContext.recentCommits.length} 次提交)，增加了排查难度`,
      actionItem: '限制单次部署的变更规模，采用更频繁的小批量发布策略',
    });
  }

  if (diagnosticResult?.meta.confidenceLevel === 'low') {
    lessons.push({
      category: 'what-could-improve',
      content: '诊断引擎置信度较低，说明当前故障模式不在已知知识库中',
      actionItem: '将本次故障案例录入知识库，丰富故障模式库',
    });
  }

  if (context.alert.timestamp && calculateTimeDiff(context.alert.timestamp, resolution.resolvedAt) > 60) {
    lessons.push({
      category: 'what-could-improve',
      content: `从检测到恢复耗时较长 (${formatDuration(calculateTimeDiff(context.alert.timestamp, resolution.resolvedAt))})，需要优化响应流程`,
      actionItem: '制定分级别响应 SLA，Critical 故障需在 15 分钟内开始实质性排查',
    });
  }

  if (context.gitContext.authorsInvolved.length > 3) {
    lessons.push({
      category: 'surprise',
      content: `短时间内涉及多位开发者 (${context.gitContext.authorsInvolved.join(', ')}) 的代码变更，可能是风险点`,
    });
  }

  if (resolution.rootCause.includes('配置') || resolution.rootCause.includes('config')) {
    lessons.push({
      category: 'surprise',
      content: '根因指向配置问题，但此类问题通常难以通过常规监控发现',
      actionItem: '引入配置漂移检测工具，对关键配置项增加校验和告警',
    });
  }

  lessons.push({
    category: 'action-item',
    content: `将本报告归档至知识库，作为 ${context.alert.service} 服务的故障参考案例`,
    actionItem: '安排下次迭代会议讨论本报告中的改进措施落实情况',
  });

  return lessons;
}

// ==================== 统计指标计算 ====================

function calculateStats(
  context: IncidentContext,
  resolution: ResolutionInfo,
): PostmortemReport['stats'] {
  const alertTimestamp = context.alert.timestamp ?? context.collectionTime;
  const resolvedTimestamp = resolution.resolvedAt;

  const totalDowntime = resolution.downtimeMinutes;
  const timeToIdentify = Math.min(
    calculateTimeDiff(alertTimestamp, context.collectionTime),
    totalDowntime,
  );
  const detectionToResolution = calculateTimeDiff(alertTimestamp, resolvedTimestamp);

  return {
    mttr: totalDowntime,
    mtti: timeToIdentify,
    detectionToResolution,
  };
}

// ==================== Markdown 报告渲染 ====================

function renderMarkdownReport(report: PostmortemReport): string {
  const severityConfig = SEVERITY_CONFIG[report.metadata.severity] ?? SEVERITY_CONFIG['SEV-3']!;
  const sections: string[] = [];

  sections.push(`# 🚨 Postmortem Report: ${report.metadata.title}`);
  sections.push('');
  sections.push(`**Date:** ${report.metadata.date} | **Duration:** ${report.metadata.duration} | **Severity:** ${severityConfig.icon} ${report.metadata.severity} (${severityConfig.label})`);
  sections.push('');

  sections.push('## 📋 Executive Summary');

  const summaryLines: string[] = [];
  summaryLines.push(`**发生了什么**: ${report.metadata.service} 发生 ${report.metadata.severity} 级别故障，持续 ${report.metadata.duration}。`);
  summaryLines.push(`**根本原因**: ${report.rootCauseAnalysis.confirmedRootCause.substring(0, 150)}${report.rootCauseAnalysis.confirmedRootCause.length > 150 ? '...' : ''}`);

  if (report.impact.usersAffected > 0) {
    summaryLines.push(`**影响范围**: 影响约 ${report.impact.usersAffected} 位用户${report.impact.userFacing ? '（面向用户）' : ''}。`);
  }

  summaryLines.push(`**如何解决**: ${report.metadata.participants.join(', ')} 通过 ${report.rootCauseAnalysis.detectionMethod} 定位问题并完成修复。`);

  sections.push(summaryLines.map((line) => `- ${line}`).join('\n'));
  sections.push('');

  sections.push('## ⏱️ Timeline');
  sections.push('');
  sections.push('| Phase | Time | Event | Actor | Evidence |');
  sections.push('|-------|------|-------|-------|----------|');

  for (const event of report.timeline) {
    const phaseConfig = PHASE_CONFIG[event.phase];
    const time = new Date(event.timestamp).toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
    });

    sections.push(
      `| ${phaseConfig.icon} ${phaseConfig.label} | ${time} | ${event.description} | ${event.actor ?? '-'} | ${event.evidence ? event.evidence.substring(0, 80) + (event.evidence.length > 80 ? '...' : '') : '-'} |`,
    );
  }

  sections.push('');

  sections.push('## 🔍 Root Cause Analysis');
  sections.push('');
  sections.push('### Confirmed Root Cause');
  sections.push('');
  sections.push(report.rootCauseAnalysis.confirmedRootCause);
  sections.push('');

  if (report.rootCauseAnalysis.contributingFactors.length > 0) {
    sections.push('### Contributing Factors');
    sections.push('');
    sections.push(report.rootCauseAnalysis.contributingFactors.map((factor) => `- ${factor}`).join('\n'));
    sections.push('');
  }

  sections.push('### Detection Method');
  sections.push('');
  sections.push(report.rootCauseAnalysis.detectionMethod);
  sections.push('');

  sections.push('## 💥 Impact Assessment');
  sections.push('');
  sections.push(`- **User Facing**: ${report.impact.userFacing ? 'Yes' : 'No'}`);
  sections.push(`- **Users Affected**: ${report.impact.usersAffected.toLocaleString()}`);
  sections.push(`- **Data Loss**: ${report.impact.dataLoss ? 'Yes ⚠️' : 'No ✅'}`);
  sections.push(`- **SLA Breach**: ${report.impact.slaBreach ? 'Yes ⚠️' : 'No ✅'}`);

  if (report.impact.revenueImpact) {
    sections.push(`- **Revenue Impact**: ${report.impact.revenueImpact}`);
  }

  sections.push('');

  sections.push('## 📈 Metrics');
  sections.push('');
  sections.push(`- **MTTR (Mean Time To Recovery)**: **${report.stats.mttr} minutes**`);
  sections.push(`- **MTTI (Mean Time To Identify)**: **${report.stats.mtti} minutes**`);
  sections.push(`- **Total Detection→Resolution**: **${report.stats.detectionToResolution} minutes**`);

  if (report.stats.mtti > 0) {
    const efficiencyRatio = ((report.stats.mttr / report.stats.detectionToResolution) * 100).toFixed(1);
    sections.push(`- **Response Efficiency**: ${efficiencyRatio}% (time to identify vs total)`);
  }

  sections.push('');

  sections.push('## ✅ Action Items & Improvements');
  sections.push('');

  const timelineGroups: Array<{ key: string; label: string; items: ImprovementPlan[] }> = [
    { key: 'immediate', label: 'Immediate (This Week)', items: [] },
    { key: '1-week', label: 'Short-term (This Month)', items: [] },
    { key: '1-month', label: 'Medium-term (This Quarter)', items: [] },
    { key: 'quarter', label: 'Long-term (Next Quarter)', items: [] },
  ];

  for (const improvement of report.improvements) {
    const group = timelineGroups.find((g) => g.key === improvement.timeline);
    if (group) {
      group.items.push(improvement);
    }
  }

  for (const group of timelineGroups) {
    if (group.items.length === 0) continue;

    sections.push(`### ${group.label}`);
    sections.push('');

    for (const item of group.items) {
      const ownerText = item.owner ? ` (@${item.owner})` : '';
      sections.push(`- [ ] **[${item.priority}]** [${CATEGORY_LABELS[item.category]}] ${item.title}${ownerText}`);
      sections.push(`  - ${item.description}`);
    }

    sections.push('');
  }

  sections.push('## 📝 Lessons Learned');
  sections.push('');

  const lessonGroups = Object.entries(LESSON_CATEGORY_LABELS);

  for (const [categoryKey, config] of lessonGroups) {
    const categoryLessons = report.lessonsLearned.filter((lesson) => lesson.category === categoryKey);

    if (categoryLessons.length === 0) continue;

    sections.push(`### ${config.emoji} ${config.title}`);
    sections.push('');

    for (const lesson of categoryLessons) {
      sections.push(`- ${lesson.content}`);
      if (lesson.actionItem) {
        sections.push(`  - ➡️ Action: ${lesson.actionItem}`);
      }
    }

    sections.push('');
  }

  sections.push('---');
  sections.push('');
  sections.push(`*Report generated by Engineering Intelligence Suite - On-Call Assistant*`);
  sections.push(`*Report ID: ${report.reportId}*`);

  return sections.join('\n');
}

// ==================== JSON 报告渲染 ====================

function renderJsonReport(report: PostmortemReport): string {
  return JSON.stringify(report, null, 2);
}

// ==================== 主报告生成器类 ====================

class DefaultPostmortemGenerator implements PostmortemGenerator {
  generate(
    context: IncidentContext,
    resolution: ResolutionInfo,
    options?: PostmortemOptions,
  ): PostmortemReport {
    validateResolutionInfo(resolution);

    console.log(`[PostmortemGenerator] Generating postmortem report for: ${context.alert.service}`);

    const opts = {
      includeTemplate: true,
      outputFormat: 'markdown' as const,
      ...options,
    };

    const alertTimestamp = context.alert.timestamp ?? context.collectionTime;
    const duration = formatDuration(resolution.downtimeMinutes);

    const baseReport: PostmortemReport = {
      reportId: generateReportId(),
      generatedAt: new Date().toISOString(),
      metadata: {
        title: `[${resolution.severity}] ${context.alert.service} - ${new Date(alertTimestamp).toLocaleDateString('zh-CN')} 故障复盘`,
        service: context.alert.service,
        severity: resolution.severity,
        date: new Date(alertTimestamp).toLocaleDateString('zh-CN'),
        duration,
        participants: [resolution.resolver, ...context.gitContext.authorsInvolved],
      },
      timeline: buildTimeline(context, resolution, opts.diagnosticResult),
      rootCauseAnalysis: buildRootCauseAnalysis(resolution, context, opts.diagnosticResult),
      impact: buildImpact(resolution),
      improvements: generateImprovements(context, resolution, opts.diagnosticResult),
      lessonsLearned: extractLessons(context, resolution, opts.diagnosticResult),
      stats: calculateStats(context, resolution),
    };

    if (opts.customSections) {
      Object.assign(baseReport, opts.customSections);
    }

    console.log(`[PostmortemGenerator] Report generated: ${baseReport.reportId}`);

    return baseReport;
  }

  renderMarkdown(report: PostmortemReport): string {
    if (!report || typeof report !== 'object') {
      throw new Error('[PostmortemGenerator] Invalid report: must be a valid PostmortemReport object');
    }

    return renderMarkdownReport(report);
  }

  renderJson(report: PostmortemReport): string {
    if (!report || typeof report !== 'object') {
      throw new Error('[PostmortemGenerator] Invalid report: must be a valid PostmortemReport object');
    }

    return renderJsonReport(report);
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建事故复盘报告（Postmortem）生成器实例
 *
 * 基于故障上下文和解决信息，自动生成结构化的 Postmortem 报告，包含：
 * - 完整时间线（检测→响应→排查→缓解→恢复 5 阶段）
 * - 根因分析（确认根因 + 贡献因素 + 检测方式）
 * - 影响评估（用户影响、SLA 违规判定）
 * - 改进措施（按 P0-P3 优先级和时间线分组）
 * - 经验教训（4 类：做得好/可改进/意外发现/行动项）
 * - 关键指标（MTTR、MTTI、检测到恢复耗时）
 *
 * 支持 Markdown 和 JSON 两种渲染格式。
 *
 * @returns Postmortem 生成器实例，提供 generate、renderMarkdown 和 renderJson 方法
 * @example
 * ```ts
 * const generator = createPostmortemGenerator();
 *
 * // 生成结构化报告数据
 * const report = generator.generate(incidentContext, {
 *   resolvedAt: '2025-01-15T14:30:00Z',
 *   rootCause: '数据库连接池耗尽',
 *   resolution: '增大连接池上限并添加熔断器',
 *   resolver: 'alice',
 *   downtimeMinutes: 45,
 *   severity: 'SEV-1',
 * }, {
 *   diagnosticResult: diagnosticResult, // 可选：传入诊断结果以增强报告
 * });
 *
 * console.log(report.metadata.title); // 报告标题
 * console.log(report.stats.mttr); // 平均恢复时间 (分钟)
 * console.log(report.improvements); // 改进措施列表
 *
 * // 渲染为 Markdown 文本
 * const markdown = generator.renderMarkdown(report);
 *
 * // 渲染为 JSON
 * const json = generator.renderJson(report);
 * ```
 */
export function createPostmortemGenerator(): PostmortemGenerator {
  return new DefaultPostmortemGenerator();
}
