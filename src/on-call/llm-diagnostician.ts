import type { LLMProvider, ChatMessage } from '../shared/llm-provider.js';
import { createDiagnostician } from './diagnostician.js';
import type { DiagnosticResult, DiagnoseOptions } from './diagnostician.js';
import type { IncidentContext } from './context-collector.js';

const DIAGNOSIS_SYSTEM_PROMPT = `你是经验丰富的 On-Call 工程师，从故障现象推断根因。

## 输出格式（严格 JSON）
{
  "hypotheses": [
    {
      "hypothesis": "根因描述",
      "likelihood": "very-likely|likely|possible|unlikely",
      "category": "code-change|configuration|dependency|infrastructure|data-issue|resource-exhaustion|traffic-spike|unknown",
      "verificationSteps": ["步骤1", "步骤2"],
      "logCommands": [{"description": "说明", "command": "命令", "platform": "linux|kubernetes|cloud-watch|generic"}]
    }
  ],
  "contextSummary": "现场总结",
  "suggestedFirstAction": "建议首步动作"
}
列出 3-5 个假设，按可能性排序。只输出 JSON。`;

interface LLMDiagRaw {
  hypotheses: Array<{
    hypothesis: string;
    likelihood: string;
    category: string;
    verificationSteps: string[];
    logCommands: Array<{ description: string; command: string; platform: string }>;
  }>;
  contextSummary: string;
  suggestedFirstAction: string;
}

export interface LLMDiagnoseOptions extends DiagnoseOptions {
  llm?: LLMProvider;
  fallbackToRuleEngine?: boolean;
}

export class LLMDiagnostician {
  private baseDiagnostician = createDiagnostician();
  private llm: LLMProvider | null;

  constructor(options: LLMDiagnoseOptions = {}) {
    this.llm = options.llm ?? null;
  }

  async generateHypotheses(context: IncidentContext, options: LLMDiagnoseOptions = {}): Promise<DiagnosticResult> {
    const provider = options.llm ?? this.llm;

    if (!provider) {
      return this.baseDiagnostician.generateHypotheses(context, options);
    }

    try {
      const raw = await this.diagnoseWithLLM(context, provider);
      return this.convertToResult(context, raw);
    } catch (error) {
      if (options.fallbackToRuleEngine !== false) {
        console.warn('[LLMDiagnostician] LLM failed, fallback:', error instanceof Error ? error.message : error);
        return this.baseDiagnostician.generateHypotheses(context, options);
      }
      throw error;
    }
  }

  private async diagnoseWithLLM(context: IncidentContext, provider: LLMProvider): Promise<LLMDiagRaw> {
    const messages: ChatMessage[] = [
      { role: 'system', content: DIAGNOSIS_SYSTEM_PROMPT },
      { role: 'user', content: this.formatContext(context) },
    ];
    return provider.chatJSON<LLMDiagRaw>(messages, {
      temperature: 0.3,
      maxTokens: 4096,
      responseFormat: 'json_object',
    });
  }

  private formatContext(ctx: IncidentContext): string {
    const parts: string[] = [];
    parts.push(`服务: ${ctx.alert.service}, 级别: ${ctx.alert.severity}`);
    parts.push(`消息: ${ctx.alert.message}`);

    if (ctx.gitContext.recentCommits.length > 0) {
      parts.push('\n最近提交:');
      ctx.gitContext.recentCommits.slice(0, 10).forEach((c: { hash: string; author: string; message: string; filesChanged: string[] }) => {
        parts.push(`  ${c.hash.slice(0, 7)} ${c.author}: ${c.message} (${c.filesChanged.length} 文件)`);
      });
    }

    if (ctx.logContext.errorLogs.length > 0) {
      parts.push('\n错误日志:');
      ctx.logContext.errorLogs.slice(0, 15).forEach((log: { file: string; line: number; level: string; content: string }) => {
        parts.push(`  [${log.level}] ${log.file}:${log.line} — ${log.content.slice(0, 200)}`);
      });
    }

    return parts.join('\n');
  }

  private convertToResult(_ctx: IncidentContext, raw: LLMDiagRaw): DiagnosticResult {
    return {
      incidentId: `INC-${Date.now()}`,
      generatedAt: new Date().toISOString(),
      contextSummary: raw.contextSummary,
      hypotheses: raw.hypotheses.slice(0, 5).map((h, i) => ({
        id: `H${i + 1}`,
        hypothesis: h.hypothesis,
        likelihood: this.normalizeLikelihood(h.likelihood),
        category: h.category as DiagnosticResult['hypotheses'][0]['category'],
        verificationSteps: h.verificationSteps.map((step, j) => ({
          step: j + 1,
          action: step,
          expectedOutcome: '',
          command: h.logCommands[j]?.command,
        })),
        logCommands: h.logCommands.map((c) => ({
          description: c.description,
          command: c.command,
          platform: c.platform as 'linux' | 'kubernetes' | 'cloud-watch' | 'generic',
        })),
        supportingEvidence: [],
        contradictingEvidence: [],
        estimatedInvestigationTime: this.estimateTime(h.category),
      })),
      meta: {
        totalHypotheses: raw.hypotheses.length,
        confidenceLevel: 'medium' as const,
        suggestedFirstAction: raw.suggestedFirstAction,
      },
    };
  }

  private normalizeLikelihood(raw: string): DiagnosticResult['hypotheses'][0]['likelihood'] {
    const map: Record<string, number> = { 'very-likely': 0.9, likely: 0.7, possible: 0.5, unlikely: 0.2 };
    return (map[raw.toLowerCase()] ?? 0.5) as DiagnosticResult['hypotheses'][0]['likelihood'];
  }

  private estimateTime(category: string): string {
    const times: Record<string, string> = {
      configuration: '5-10 min', 'code-change': '15-30 min', dependency: '10-20 min',
      infrastructure: '10-30 min', 'data-issue': '15-30 min', 'resource-exhaustion': '5-15 min',
      'traffic-spike': '5-10 min', unknown: '30+ min',
    };
    return times[category] ?? times.unknown!;
  }
}

export function createLLMDiagnostician(options?: LLMDiagnoseOptions): LLMDiagnostician {
  return new LLMDiagnostician(options);
}
