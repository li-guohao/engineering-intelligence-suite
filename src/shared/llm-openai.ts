import type { LLMProvider, LLMResponse, ChatMessage, LLMOptions } from './llm-provider.js';
import { LLMError } from './llm-provider.js';

const DEFAULT_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_MODEL = 'gpt-4o-mini';
const MAX_RETRIES = 3;
const RETRY_DELAY_MS = 1000;
const TIMEOUT_MS = 30000;

interface OpenAIProviderOptions {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

export class OpenAIProvider implements LLMProvider {
  readonly type = 'openai' as const;
  readonly defaultModel: string;

  private apiKey: string;
  private baseURL: string;

  constructor(options: OpenAIProviderOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.OPENAI_API_KEY ?? '';
    this.baseURL = options.baseURL ?? process.env.OPENAI_BASE_URL ?? DEFAULT_BASE_URL;
    this.defaultModel = options.model ?? process.env.OPENAI_MODEL ?? DEFAULT_MODEL;
  }

  async chat(messages: ChatMessage[], options: LLMOptions = {}): Promise<LLMResponse> {
    const startTime = Date.now();
    const model = options.model ?? this.defaultModel;
    const url = `${this.baseURL.replace(/\/$/, '')}/chat/completions`;

    const body = {
      model,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      temperature: options.temperature ?? 0.3,
      max_tokens: options.maxTokens ?? 4096,
      top_p: options.topP,
      response_format: options.responseFormat === 'json_object'
        ? { type: 'json_object' }
        : undefined,
    };

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      try {
        const response = await this.fetchWithTimeout(url, body);
        const data = await response.json() as Record<string, unknown>;

        if (!response.ok) {
          const errorMsg = (data.error as Record<string, unknown>)?.message as string ?? `HTTP ${response.status}`;
          if (response.status === 429 && attempt < MAX_RETRIES - 1) {
            await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1)));
            continue;
          }
          throw new LLMError(`OpenAI API error: ${errorMsg}`, `OPENAI_${response.status}`, response.status === 429);
        }

        const choices = data.choices as Array<Record<string, unknown>> | undefined;
        const choice = choices?.[0];
        const content = (choice?.message as Record<string, unknown>)?.content as string ?? '';
        const usage = data.usage as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;

        return {
          content,
          model,
          provider: 'openai',
          usage: usage
            ? { promptTokens: usage.prompt_tokens ?? 0, completionTokens: usage.completion_tokens ?? 0, totalTokens: usage.total_tokens ?? 0 }
            : undefined,
          latencyMs: Date.now() - startTime,
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (lastError instanceof LLMError && !lastError.retryable) throw lastError;
        if (attempt < MAX_RETRIES - 1) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1)));
        }
      }
    }

    throw lastError ?? new LLMError('OpenAI provider failed after retries', 'OPENAI_RETRY_EXHAUSTED');
  }

  async chatJSON<T>(messages: ChatMessage[], options: LLMOptions = {}): Promise<T> {
    const response = await this.chat(messages, { ...options, responseFormat: 'json_object' });
    try {
      return JSON.parse(response.content) as T;
    } catch {
      throw new LLMError('Failed to parse JSON response from OpenAI', 'OPENAI_PARSE_ERROR');
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const url = `${this.baseURL.replace(/\/$/, '')}/models`;
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(5000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  private async fetchWithTimeout(url: string, body: Record<string, unknown>): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      return await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

export function createOpenAIProvider(options?: OpenAIProviderOptions): OpenAIProvider {
  return new OpenAIProvider(options);
}
