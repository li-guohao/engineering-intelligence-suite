import type { LLMProvider, LLMResponse, ChatMessage, LLMOptions } from './llm-provider.js';

interface MockProviderOptions {
  responses?: Record<string, string>;
  latencyMs?: number;
}

export class MockProvider implements LLMProvider {
  readonly type = 'mock' as const;
  readonly defaultModel = 'mock-model';

  private responses: Record<string, string>;
  private latencyMs: number;

  constructor(options: MockProviderOptions = {}) {
    this.responses = options.responses ?? {};
    this.latencyMs = options.latencyMs ?? 0;
  }

  async chat(messages: ChatMessage[], options: LLMOptions = {}): Promise<LLMResponse> {
    if (this.latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    }

    const key = messages.map((m) => m.content).join('|');
    const content = this.responses[key] ?? this.generateFallbackResponse(messages);

    return {
      content,
      model: options.model ?? this.defaultModel,
      provider: 'mock',
      usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      latencyMs: this.latencyMs,
    };
  }

  async chatJSON<T>(messages: ChatMessage[], options: LLMOptions = {}): Promise<T> {
    const response = await this.chat(messages, options);
    try {
      return JSON.parse(response.content) as T;
    } catch {
      return { _mock: true, input: messages.map((m) => m.content) } as unknown as T;
    }
  }

  async healthCheck(): Promise<boolean> {
    return true;
  }

  private generateFallbackResponse(messages: ChatMessage[]): string {
    const lastUserMsg = [...messages].reverse().find((m) => m.role === 'user');
    if (lastUserMsg) {
      return `[Mock Response] Processing: "${lastUserMsg.content.slice(0, 50)}..."`;
    }
    return '[Mock Response] No user message found';
  }
}

export function createMockProvider(options?: MockProviderOptions): MockProvider {
  return new MockProvider(options);
}
