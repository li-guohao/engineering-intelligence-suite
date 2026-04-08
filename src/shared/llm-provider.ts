export type LLMProviderType = 'openai' | 'anthropic' | 'ollama' | 'mock';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMOptions {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  model?: string;
  responseFormat?: 'text' | 'json_object';
}

export interface LLMResponse {
  content: string;
  model: string;
  provider: LLMProviderType;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  latencyMs: number;
}

export interface LLMProvider {
  readonly type: LLMProviderType;
  readonly defaultModel: string;

  chat(messages: ChatMessage[], options?: LLMOptions): Promise<LLMResponse>;

  chatJSON<T>(messages: ChatMessage[], options?: LLMOptions): Promise<T>;

  healthCheck(): Promise<boolean>;
}

export class LLMError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable: boolean = false,
  ) {
    super(message);
    this.name = 'LLMError';
  }
}
