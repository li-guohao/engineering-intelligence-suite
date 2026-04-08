import type { LLMProvider, LLMResponse, ChatMessage, LLMOptions } from './llm-provider.js';

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const DEFAULT_MODEL = 'claude-sonnet-4-20250514';
const TIMEOUT_MS = 60000;

interface AnthropicProviderOptions {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

export class AnthropicProvider implements LLMProvider {
  readonly type = 'anthropic' as const;
  readonly defaultModel: string;

  private apiKey: string;
  private baseURL: string;

  constructor(options: AnthropicProviderOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY ?? '';
    this.baseURL = options.baseURL ?? process.env.ANTHROPIC_BASE_URL ?? DEFAULT_BASE_URL;
    this.defaultModel = options.model ?? process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL;
  }

  async chat(messages: ChatMessage[], options: LLMOptions = {}): Promise<LLMResponse> {
    const startTime = Date.now();
    const model = options.model ?? this.defaultModel;
    const url = `${this.baseURL.replace(/\/$/, '')}/v1/messages`;

    const systemMessage = messages.find((m) => m.role === 'system');
    const chatMessages = messages.filter((m) => m.role !== 'system');

    const body: Record<string, unknown> = {
      model,
      max_tokens: options.maxTokens ?? 4096,
      temperature: options.temperature ?? 0.3,
      top_p: options.topP,
      messages: chatMessages.map((m) => ({ role: m.role, content: m.content })),
    };

    if (systemMessage) {
      body.system = systemMessage.content;
    }

    if (options.responseFormat === 'json_object') {
      // Anthropic doesn't have native JSON mode, instruct via system prompt
      body.system = `${body.system ?? ''}\n\nYou must respond with valid JSON only.`;
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const data = await response.json() as Record<string, unknown>;

      if (!response.ok) {
        const errorMsg = (data.error as Record<string, unknown>)?.message as string ?? `HTTP ${response.status}`;
        throw new Error(`Anthropic API error: ${errorMsg}`);
      }

      const textBlock = data.content as Array<{ type: string; text: string }> | undefined;
      const content = textBlock?.find((b) => b.type === 'text')?.text ?? '';
      const usage = data.usage as { input_tokens?: number; output_tokens?: number } | undefined;

      return {
        content,
        model,
        provider: 'anthropic',
        usage: usage
          ? { promptTokens: usage.input_tokens ?? 0, completionTokens: usage.output_tokens ?? 0, totalTokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0) }
          : undefined,
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Anthropic request timed out after ${TIMEOUT_MS}ms`);
      }
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async chatJSON<T>(messages: ChatMessage[], options: LLMOptions = {}): Promise<T> {
    const response = await this.chat(messages, options);
    try {
      const jsonMatch = response.content.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/);
      const jsonStr = jsonMatch ? jsonMatch[1]! : response.content;
      return JSON.parse(jsonStr) as T;
    } catch {
      throw new Error('Failed to parse JSON response from Anthropic');
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const response = await fetch(`${this.baseURL.replace(/\/$/, '')}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({ model: this.defaultModel, max_tokens: 10, messages: [{ role: 'user', content: 'ping' }] }),
        signal: AbortSignal.timeout(5000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

export function createAnthropicProvider(options?: AnthropicProviderOptions): AnthropicProvider {
  return new AnthropicProvider(options);
}
