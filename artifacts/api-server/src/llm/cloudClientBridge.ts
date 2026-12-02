import { CloudClient, type ChatMessage, type CloudProvider } from './cloudclient';
// adjust path if your file is named cloudclient.ts vs cloudClient.ts

export type CloudClientMode = 'off' | 'byok' | 'after_workers';

function getRuntimeEnv(): Record<string, string | undefined> {
  return (globalThis as typeof globalThis & {
    process?: { env?: Record<string, string | undefined> };
  }).process?.env ?? {};
}

export function getCloudClientMode(env: Record<string, string | undefined> = getRuntimeEnv()): CloudClientMode {
  const m = (env.ANIMA_CLOUD_CLIENT_MODE || 'off').toLowerCase();
  if (m === 'byok' || m === 'after_workers') return m;
  return 'off';
}

export function createOptionalCloudClient(env: Record<string, string | undefined> = getRuntimeEnv()): CloudClient | null {
  const key = env.ANIMA_CLOUD_API_KEY?.trim();
  if (!key) return null;

  const provider = (env.ANIMA_CLOUD_PROVIDER || 'openrouter') as CloudProvider;
  return new CloudClient({
    provider,
    apiKey: key,
    model: env.ANIMA_CLOUD_MODEL || defaultModel(provider),
    baseUrl: env.ANIMA_CLOUD_BASE_URL,
    name: env.ANIMA_CLOUD_NAME,
  });
}

function defaultModel(provider: CloudProvider): string {
  switch (provider) {
    case 'anthropic': return 'claude-sonnet-4-5';
    case 'google': return 'gemini-2.5-flash';
    case 'kimi': return 'moonshot-v1-8k';
    case 'deepseek': return 'deepseek-chat';
    case 'nvidia': return 'meta/llama-3.1-8b-instruct';
    case 'openrouter': return 'openai/gpt-4o-mini';
    default: return 'gpt-4o-mini';
  }
}

/** One-shot non-stream or stream via onToken. Returns null if cloud client not configured. */
export async function tryCloudClientChat(opts: {
  messages: ChatMessage[];
  imageBase64?: string;
  temperature?: number;
  maxTokens?: number;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
}): Promise<{ text: string; provider: string; model: string } | null> {
  const env = opts.env ?? getRuntimeEnv();
  if (getCloudClientMode(env) === 'off') return null;

  const client = createOptionalCloudClient(env);
  if (!client?.isConfigured) return null;

  const text = await client.send({
    messages: opts.messages,
    imageBase64: opts.imageBase64,
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    onToken: opts.onToken,
    signal: opts.signal,
  });

  if (text.startsWith('ERROR:')) {
    throw new Error(text);
  }

  return {
    text,
    provider: env.ANIMA_CLOUD_PROVIDER || 'openrouter',
    model: env.ANIMA_CLOUD_MODEL || 'unknown',
  };
}