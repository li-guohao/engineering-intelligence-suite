import type { LLMProvider, ChatMessage } from '../shared/llm-provider.js';
import { createPostmortemGenerator } from './postmortem.js';
import type { IncidentContext } from './context-collector.js';
import type { DiagnosticResult } from './diagnostician.js';
import type { PostmortemReport, ResolutionInfo } from './postmortem.js';

const POSTMORTEM_SYSTEM_PROMPT = `你是资深事故复盘专家，基于故障信息生成专业 Postmortem。

## 输出格式（严格 JSON）
{
  "title": "事故标题",
  "executiveSummary": "执行摘要（3-5句话）",
  "timeline": [
    {"phase": "detection|response|investigation|mitigation|resolution", "timestamp": "ISO时间或相对时间", "description": "事件描述"}
  ],
  "rootCauseAnalysis": {
    "primaryCause": "主要根因",
    "contributingFactors": ["因素1", "因素2"],
    "category": "code-bug|infrastructure|configuration|third-party|human-error|unknown",
    "rootCauseConfidence": "high|medium|low"
  },
  "impactAssessment": {
    "affectedUsersEstimate": "影响用户数（如\"约5000用户\"）",
    "downtimeDuration": "停机时长",
    "servicesAffected": ["服务列表"],
    "businessImpact": "业务影响"
  },
  "improvements": [
    {
      "priority": "P0|P1|P2|P3",
      "timeline": "immediate|1-week|1-month|quarter",
      "category": "process|tooling|monitoring|training|architecture",
      "title": "改进项标题",
      "description": "详细描述",
      "owner": "建议负责人"
    }
  ],
  "lessonsLearned": {
    "whatWentWell": ["做得好的地方"],
    "whatCouldImprove": ["可以改进的地方"],
    "surprises": ["意外发现"],
    "actionItems": ["具体行动项"]
  },
  "mttrMinutes": 30,
  "mttiMinutes": 15
}
客观、事实驱动，不指责。只输出 JSON。`;

interface LLMPostmortemRaw {
  title: string;
  executiveSummary: string;
  timeline: Array<{ phase: string; timestamp: string; description: string }>;
  rootCauseAnalysis: {
    primaryCause: string;
    contributingFactors: string[];
    category: string;
    rootCauseConfidence: string;
  };
  impactAssessment: {
    affectedUsersEstimate: string;
    downtimeDuration: string;
    servicesAffected: string[];
    businessImpact: string;
  };
  improvements: Array<{
    id: string;
    priority: string;
    timeline: string;
    category: string;
    title: string;
    description: string;
    owner?: string;
  }>;
  lessonsLearned: {
    whatWentWell: string[];
    whatCouldImprove: string[];
    surprises: string[];
    actionItems: string[];
  };
  mttrMinutes: number;
  mttiMinutes: number;
}

export interface LLMPostmortemOptions {
  llm?: LLMProvider;
  fallbackToRuleEngine?: boolean;
}

export class LLMPostmortemGenerator {
  private baseGenerator = createPostmortemGenerator();
  private llm: LLMProvider | null;

  constructor(options: LLMPostmortemOptions = {}) {
    this.llm = options.llm ?? null;
  }

  async generate(
    context: IncidentContext,
    diagnostic: DiagnosticResult,
    resolution: ResolutionInfo,
    options: LLMPostmortemOptions = {},
  ): Promise<PostmortemReport> {
    const provider = options.llm ?? this.llm;

    if (!provider) {
      return this.baseGenerator.generate(context, resolution);
    }

    try {
      const raw = await this.generateWithLLM(context, diagnostic, resolution, provider);
      return this.convertToReport(raw, resolution);
    } catch (error) {
      if (options.fallbackToRuleEngine !== false) {
        console.warn('[LLMPostmortem] LLM failed, fallback:', error instanceof Error ? error.message : error);
        return this.baseGenerator.generate(context, resolution);
      }
      throw error;
    }
  }

  private async generateWithLLM(
    context: IncidentContext,
    diagnostic: DiagnosticResult,
    resolution: ResolutionInfo,
    provider: LLMProvider,
  ): Promise<LLMPostmortemRaw> {
    const inputText = this.buildInput(context, diagnostic, resolution);

    const messages: ChatMessage[] = [
      { role: 'system', content: POSTMORTEM_SYSTEM_PROMPT },
      { role: 'user', content: inputText },
    ];

    return provider.chatJSON<LLMPostmortemRaw>(messages, {
      temperature: 0.3,
      maxTokens: 6000,
      responseFormat: 'json_object',
    });
  }

  private buildInput(context: IncidentContext, diagnostic: DiagnosticResult, resolution: ResolutionInfo): string {
    const parts: string[] = [];

    parts.push('## 基本信息');
    parts.push(`服务: ${context.alert.service}, 级别: ${context.alert.severity}`);
    parts.push(`告警: ${context.alert.message}`);
    parts.push(`解决时间: ${resolution.resolvedAt}`);
    parts.push(`根因: ${resolution.rootCause}`);
    parts.push(`方案: ${resolution.resolution}`);

    if (diagnostic.hypotheses.length > 0) {
      parts.push('\n## 诊断假设');
      diagnostic.hypotheses.slice(0, 5).forEach((h) => {
        parts.push(`- [${h.likelihood}] ${h.hypothesis} (${h.category})`);
      });
    }

    if (context.gitContext.recentCommits.length > 0) {
      parts.push('\n## 相关变更');
      context.gitContext.recentCommits.slice(0, 8).forEach((c) => {
        parts.push(`- ${c.hash.slice(0, 7)} ${c.author}: ${c.message}`);
      });
    }

    if (context.logContext.errorLogs.length > 0) {
      parts.push('\n## 关键日志');
      context.logContext.errorLogs.slice(0, 10).forEach((log) => {
        parts.push(`[${log.file}:${log.line}] ${log.content.slice(0, 150)}`);
      });
    }

    return parts.join('\n');
  }

  private convertToReport(raw: LLMPostmortemRaw, resolution: ResolutionInfo): PostmortemReport {
    const now = new Date().toISOString();
    return {
      reportId: `PM-${Date.now()}`,
      generatedAt: now,
      metadata: {
        title: raw.title,
        service: '',
        severity: resolution.severity,
        date: now.split('T')[0]!,
        duration: raw.impactAssessment.downtimeDuration,
        participants: [],
      },
      timeline: raw.timeline.map((t) => ({
        phase: t.phase as PostmortemReport['timeline'][0]['phase'],
        timestamp: t.timestamp,
        description: t.description,
      })),
      rootCauseAnalysis: {
        confirmedRootCause: raw.rootCauseAnalysis.primaryCause,
        contributingFactors: raw.rootCauseAnalysis.contributingFactors,
        detectionMethod: 'LLM-assisted analysis',
      },
      impact: {
        userFacing: true,
        usersAffected: this.parseUserCount(raw.impactAssessment.affectedUsersEstimate),
        revenueImpact: raw.impactAssessment.businessImpact,
        slaBreach: (raw.mttrMinutes ?? 30) > 60,
      },
      improvements: raw.improvements.map((imp) => ({
        id: imp.id ?? `IMP-${Date.now()}`,
        priority: imp.priority as PostmortemReport['improvements'][0]['priority'],
        timeline: imp.timeline as PostmortemReport['improvements'][0]['timeline'],
        category: imp.category as PostmortemReport['improvements'][0]['category'],
        title: imp.title,
        description: imp.description,
        owner: imp.owner,
        status: 'open' as const,
      })),
      lessonsLearned: [
        ...raw.lessonsLearned.whatWentWell.map((l) => ({ category: 'what-went-well' as const, content: l })),
        ...raw.lessonsLearned.whatCouldImprove.map((l) => ({ category: 'what-could-improve' as const, content: l })),
        ...raw.lessonsLearned.surprises.map((l) => ({ category: 'surprise' as const, content: l })),
        ...raw.lessonsLearned.actionItems.map((l) => ({ category: 'action-item' as const, content: l, actionItem: l })),
      ],
      stats: {
        mttr: raw.mttrMinutes ?? 30,
        mtti: raw.mttiMinutes ?? 15,
        detectionToResolution: (raw.mttrMinutes ?? 30) + (raw.mttiMinutes ?? 15),
      },
    };
  }

  private parseUserCount(estimate: string): number {
    const match = estimate.match(/(\d+)/);
    return match ? parseInt(match[1]!, 10) : 0;
  }
}

export function createLLMPostmortemGenerator(options?: LLMPostmortemOptions): LLMPostmortemGenerator {
  return new LLMPostmortemGenerator(options);
}
