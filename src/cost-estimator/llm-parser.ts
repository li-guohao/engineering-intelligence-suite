import type { LLMProvider, ChatMessage } from '../shared/llm-provider.js';
import { createRequirementParser } from './parser.js';
import type { ParsedSubTask, ParsedRequirement } from './parser.js';

const REQUIREMENT_PARSE_SYSTEM_PROMPT = `你是一个资深的技术需求分析师。将自然语言需求拆解为结构化子任务。

## 输出格式（严格 JSON）
{
  "subTasks": [
    {
      "id": "T1",
      "title": "任务标题",
      "description": "详细描述",
      "type": "setup|schema-change|api-endpoint|business-logic|ui-component|integration|testing|documentation|deployment",
      "estimatedComplexity": 1|2|3|4|5,
      "notes": "额外说明"
    }
  ],
  "dependencies": [
    {"from": "T2", "to": "T1", "reason": "原因"}
  ],
  "assumptions": ["假设"],
  "risks": ["风险"]
}

每个子任务应在 0.5~2 个工作日内完成。只输出 JSON。`;

interface LLMParseRaw {
  subTasks: Array<{
    id: string;
    title: string;
    description: string;
    type: string;
    estimatedComplexity: number;
    notes?: string;
  }>;
  dependencies: Array<{ from: string; to: string; reason: string }>;
  assumptions: string[];
  risks: string[];
}

export interface LLMLegacyParseOptions {
  llm?: LLMProvider;
  fallbackToRuleEngine?: boolean;
}

export class LLMLegacyParser {
  private baseParser = createRequirementParser();
  private llm: LLMProvider | null;

  constructor(options: LLMLegacyParseOptions = {}) {
    this.llm = options.llm ?? null;
  }

  async parse(requirementsText: string, options: LLMLegacyParseOptions = {}): Promise<ParsedRequirement> {
    const provider = options.llm ?? this.llm;

    if (!provider) {
      return this.baseParser.parse(requirementsText);
    }

    try {
      const raw = await this.parseWithLLM(requirementsText, provider);
      return this.convertToParsedRequirement(raw, requirementsText);
    } catch (error) {
      if (options.fallbackToRuleEngine !== false) {
        console.warn('[LLMLegacyParser] LLM failed, falling back:', error instanceof Error ? error.message : error);
        return this.baseParser.parse(requirementsText);
      }
      throw error;
    }
  }

  private async parseWithLLM(text: string, provider: LLMProvider): Promise<LLMParseRaw> {
    const messages: ChatMessage[] = [
      { role: 'system', content: REQUIREMENT_PARSE_SYSTEM_PROMPT },
      { role: 'user', content: `分析以下技术需求：\n\n${text}` },
    ];
    const result = await provider.chatJSON<LLMParseRaw>(messages, {
      temperature: 0.2,
      responseFormat: 'json_object',
    });
    if (!result.subTasks?.length) throw new Error('LLM returned empty subTasks');
    return result;
  }

  private convertToParsedRequirement(raw: LLMParseRaw, originalText: string): ParsedRequirement {
    const TASK_TYPE_MAP: Record<string, ParsedSubTask['type']> = {
      setup: 'setup', schema: 'schema-change', 'api': 'api-endpoint',
      business: 'business-logic', ui: 'ui-component', integration: 'integration',
      test: 'testing', doc: 'documentation', deploy: 'deployment',
    };

    const subTasks: ParsedSubTask[] = raw.subTasks.map((st, idx) => ({
      id: st.id ?? `T${idx + 1}`,
      title: st.title,
      description: st.description,
      type: this.resolveTaskType(st.type, TASK_TYPE_MAP),
      estimatedComplexity: Math.max(1, Math.min(5, Math.round(st.estimatedComplexity))) as 1 | 2 | 3 | 4 | 5,
      complexity: this.complexityToLevel(st.estimatedComplexity),
      uncertainty: 'medium' as const,
      dependencies: raw.dependencies
        .filter((d) => d.to === (st.id ?? `T${idx + 1}`))
        .map((d) => d.from),
      involvedModules: [],
    }));

    const dependencyGraph = this.buildDependencyGraph(raw.dependencies);

    return {
      id: `REQ-${Date.now()}`,
      originalText,
      featurePoints: [],
      nonFunctionalRequirements: [],
      subTasks,
      dependencyGraph,
      metadata: {
        complexity: subTasks.length > 5 ? 'complex' : subTasks.length > 2 ? 'medium' : 'simple',
        clarity: raw.assumptions.length > 0 ? 'moderate' : 'clear',
        estimatedSubTasks: subTasks.length,
        confidence: 0.85,
      },
    };
  }

  private resolveTaskType(raw: string, map: Record<string, ParsedSubTask['type']>): ParsedSubTask['type'] {
    const normalized = raw.toLowerCase().replace(/[-_\s]/g, '');
    for (const [key, value] of Object.entries(map)) {
      if (normalized.includes(key)) return value;
    }
    return 'business-logic';
  }

  private complexityToLevel(score: number): ParsedSubTask['complexity'] {
    if (score <= 1) return 'trivial';
    if (score <= 2) return 'simple';
    if (score <= 3) return 'moderate';
    if (score <= 4) return 'complex';
    return 'very-complex';
  }

  private buildDependencyGraph(deps: Array<{ from: string; to: string }>): ParsedRequirement['dependencyGraph'] {
    const nodeIds = new Set<string>();
    deps.forEach((d) => { nodeIds.add(d.from); nodeIds.add(d.to); });

    const nodes = Array.from(nodeIds).map((id) => ({ id, dependencies: deps.filter((d) => d.to === id).map((d) => d.from) }));
    const hasCycle = false;
    const topologicalOrder = nodes.map((n) => n.id);

    return { nodes, hasCycle, topologicalOrder };
  }
}

export function createLLMLegacyParser(options?: LLMLegacyParseOptions): LLMLegacyParser {
  return new LLMLegacyParser(options);
}
