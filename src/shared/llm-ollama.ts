import type { LLMProvider, LLMResponse, ChatMessage, LLMOptions } from './llm-provider.js';

const DEFAULT_HOST = 'http://localhost:11434';
const DEFAULT_MODEL = 'qwen2.5:7b';
const TIMEOUT_MS = 120000;

interface OllamaProviderOptions {
  host?: string;
  model?: string;
}

export class OllamaProvider implements LLMProvider {
  readonly type = 'ollama' as const;
  readonly defaultModel: string;

  private host: string;

  constructor(options: OllamaProviderOptions = {}) {
    this.host = options.host ?? process.env.OLLAMA_HOST ?? DEFAULT_HOST;
    this.defaultModel = options.model ?? process.env.OLLAMA_MODEL ?? DEFAULT_MODEL;
  }

  async chat(messages: ChatMessage[], options: LLMOptions = {}): Promise<LLMResponse> {
    const startTime = Date.now();
    const model = options.model ?? this.defaultModel;
    const url = `${this.host.replace(/\/$/, '')}/api/chat`;

    const systemMessage = messages.find((m) => m.role === 'system');
    const chatMessages = messages.filter((m) => m.role !== 'system');

    const body: Record<string, unknown> = {
      model,
      messages: [
        ...(systemMessage ? [{ role: 'system', content: systemMessage.content }] : []),
        ...chatMessages.map((m) => ({ role: m.role, content: m.content })),
      ],
      stream: false,
      options: {
        temperature: options.temperature ?? 0.3,
        num_predict: options.maxTokens ?? 4096,
        top_p: options.topP,
      },
    };

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const data = await response.json() as Record<string, unknown>;

      if (!response.ok) {
        const errorMsg = (data.error as string) ?? `HTTP ${response.status}`;
        throw new Error(`Ollama API error: ${errorMsg}`);
      }

      const content = (data.message as Record<string, unknown>)?.content as string ?? '';

      return {
        content,
        model,
        provider: 'ollama',
        latencyMs: Date.now() - startTime,
      };
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw new Error(`Ollama request timed out after ${TIMEOUT_MS}ms`);
      }
      if ((error as Error).message?.includes('ECONNREFUSED')) {
        throw new Error(`Ollama not running at ${this.host}. Start with: ollama serve`);
      }
      throw error instanceof Error ? error : new Error(String(error));
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async chatJSON<T>(messages: ChatMessage[], options: LLMOptions = {}): Promise<T> {
    const response = await this.chat(messages, options);
    try {
      return JSON.parse(response.content) as T;
    } catch {
      throw new Error('Failed to parse JSON response from Ollama');
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      const response = await fetch(`${this.host.replace(/\/$/, '')}/api/tags`, {
        signal: AbortSignal.timeout(3000),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<string[]> {
    try {
      const response = await fetch(`${this.host.replace(/\/$/, '')}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });
      const data = await response.json() as { models?: Array<{ name: string }> };
      return (data.models ?? []).map((m) => m.name);
    } catch {
      return [];
    }
  }
}

export function createOllamaProvider(options?: OllamaProviderOptions): OllamaProvider {
  return new OllamaProvider(options);
}
