import type { LLMProviderType } from './llm-provider.js';
import type { LLMProvider } from './llm-provider.js';
import { createOpenAIProvider } from './llm-openai.js';
import { createAnthropicProvider } from './llm-anthropic.js';
import { createOllamaProvider } from './llm-ollama.js';
import { createMockProvider } from './llm-mock.js';

export interface EISConfig {
  llm: {
    enabled: boolean;
    provider: LLMProviderType;
    model?: string;
    fallbackProviders?: LLMProviderType[];
    retryAttempts: number;
    retryDelayMs: number;
    timeoutMs: number;
  };
}

const DEFAULT_CONFIG: EISConfig = {
  llm: {
    enabled: false,
    provider: 'openai',
    fallbackProviders: ['ollama', 'mock'],
    retryAttempts: 2,
    retryDelayMs: 1000,
    timeoutMs: 30000,
  },
};

function detectProviderFromEnv(): LLMProviderType | null {
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic';
  if (process.env.OPENAI_API_KEY) {
    const baseURL = process.env.OPENAI_BASE_URL ?? '';
    if (baseURL.includes('moonshot') || baseURL.includes('kimi')) return 'openai';
    if (baseURL.includes('ollama')) return 'ollama';
    return 'openai';
  }
  if (process.env.OLLAMA_HOST || process.env.OLLAMA_MODEL) return 'ollama';
  return null;
}

export function loadConfig(_configPath?: string): EISConfig {
  const envProvider = detectProviderFromEnv();

  const config: EISConfig = {
    ...DEFAULT_CONFIG,
    llm: {
      ...DEFAULT_CONFIG.llm,
      enabled: process.env.EIS_LLM_ENABLED === 'true' || process.env.EIS_LLM_ENABLED === '1' || !!envProvider,
      provider: (process.env.EIS_LLM_PROVIDER as LLMProviderType) ?? envProvider ?? DEFAULT_CONFIG.llm.provider,
      model: process.env.EIS_LLM_MODEL ?? undefined,
      timeoutMs: parseInt(process.env.EIS_LLM_TIMEOUT_MS ?? `${DEFAULT_CONFIG.llm.timeoutMs}`, 10),
    },
  };

  return config;
}

export function createLLMProvider(providerType?: LLMProviderType, config?: Partial<EISConfig['llm']>): LLMProvider {
  const effectiveConfig = loadConfig();
  const llmConfig = { ...effectiveConfig.llm, ...config };
  const type = providerType ?? llmConfig.provider;

  switch (type) {
    case 'openai':
      return createOpenAIProvider({ model: llmConfig.model });
    case 'anthropic':
      return createAnthropicProvider({ model: llmConfig.model });
    case 'ollama':
      return createOllamaProvider({ model: llmConfig.model });
    case 'mock':
      return createMockProvider();
    default:
      throw new Error(`Unknown LLM provider type: ${type}`);
  }
}

export async function createLLMProviderWithFallback(
  primaryType?: LLMProviderType,
  config?: Partial<EISConfig['llm']>,
): Promise<LLMProvider> {
  const effectiveConfig = loadConfig();
  const llmConfig = { ...effectiveConfig.llm, ...config };
  const providers: LLMProviderType[] = [
    primaryType ?? llmConfig.provider,
    ...(llmConfig.fallbackProviders ?? []),
  ];

  for (const pType of providers) {
    try {
      const provider = createLLMProvider(pType, config);
      const healthy = await provider.healthCheck();
      if (healthy) return provider;
    } catch {
      continue;
    }
  }

  return createMockProvider();
}
