/**
 * Unified inference façade for Anima Protocol.
 * Routes to:
 *   - local / custom OpenAI-compatible (Ollama, vLLM, PrivateLM server, own model)
 *   - CloudClient (OpenAI, OpenRouter, Anthropic, Gemini, Kimi, DeepSeek, NVIDIA, custom)
 * Does not replace llmFailover — it is a clean adapter the failover (or a BYOK path) can call.
 */

// Keep the inference façade self-contained: cloudClient is not present in this
// package, so provide the small compatible surface used below.
type CloudProvider =
  | 'openai'
  | 'openrouter'
  | 'anthropic'
  | 'google'
  | 'kimi'
  | 'deepseek'
  | 'nvidia'
  | 'custom';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface CloudClientConfig {
  provider: CloudProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  name?: string;
}

interface SendOptions {
  messages: ChatMessage[];
  imageBase64?: string;
  temperature?: number;
  maxTokens?: number;
  onToken?: (token: string) => void;
  signal?: AbortSignal;
}

class CloudClient {
  private activeAbort: AbortController | null = null;

  constructor(readonly config: CloudClientConfig) {}

  get isConfigured(): boolean {
    return Boolean(this.config.apiKey);
  }

  cancel(): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
  }

  async send(options: SendOptions): Promise<string> {
    const endpoints: Partial<Record<CloudProvider, string>> = {
      openai: 'https://api.openai.com/v1',
      openrouter: 'https://openrouter.ai/api/v1',
      anthropic: 'https://api.anthropic.com/v1',
      google: 'https://generativelanguage.googleapis.com/v1beta/openai',
      kimi: 'https://api.moonshot.cn/v1',
      deepseek: 'https://api.deepseek.com/v1',
      nvidia: 'https://integrate.api.nvidia.com/v1',
    };
    const baseUrl = (this.config.baseUrl || endpoints[this.config.provider] || '').replace(/\/+$/, '');
    if (!baseUrl) throw new Error('CloudClient: baseUrl is required for custom providers');

    const controller = new AbortController();
    this.activeAbort = controller;
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    const messages = options.messages.map((message, index) => {
      if (message.role === 'user' && index === options.messages.length - 1 && options.imageBase64) {
        return {
          role: message.role,
          content: [
            { type: 'text', text: message.content },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${options.imageBase64}` } },
          ],
        };
      }
      return message;
    });

    try {
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: this.config.model,
          messages,
          temperature: options.temperature,
          max_tokens: options.maxTokens,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Cloud LLM ${response.status}: ${(await response.text()).slice(0, 400)}`);
      }

      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content ?? '';
      const text = typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content.map((part: { text?: string }) => part.text ?? '').join('')
          : '';
      if (text && options.onToken) options.onToken(text);
      return text;
    } finally {
      if (this.activeAbort === controller) this.activeAbort = null;
    }
  }
}

export type InferenceBackend =
  | 'local'          // ANIMA_LOCAL_LLM_*  (PrivateLM, Ollama, vLLM, own server)
  | 'cloud'          // multi-provider CloudClient
  | 'auto';          // prefer local when configured, else cloud

export interface InferenceConfig {
  backend?: InferenceBackend;

  // Local / PrivateLM / any OpenAI-compatible host
  localBaseUrl?: string;       // e.g. https://phone-cluster.local:8080/v1  or Ollama
  localApiKey?: string;
  localModel?: string;         // anima-chat, etc.

  // CloudClient (when backend is cloud or auto falls through)
  cloud?: CloudClientConfig;

  temperature?: number;
  maxTokens?: number;
}

export interface InferenceResult {
  text: string;
  provider: string;            // 'local' | 'openai' | 'anthropic' | ...
  model: string;
  failedOver: boolean;
  backend: 'local' | 'cloud';
}

export class InferenceService {
  private config: Required<Pick<InferenceConfig, 'backend' | 'temperature' | 'maxTokens'>> &
    InferenceConfig;
  private cloud: CloudClient | null = null;
  private activeAbort: AbortController | null = null;

  constructor(cfg: InferenceConfig = {}) {
    this.config = {
      backend: cfg.backend ?? 'auto',
      temperature: cfg.temperature ?? 0.7,
      maxTokens: cfg.maxTokens ?? 2048,
      ...cfg,
    };

    if (cfg.cloud?.apiKey) {
      this.cloud = new CloudClient(cfg.cloud);
    }
  }

  get hasLocal(): boolean {
    return Boolean(this.config.localBaseUrl?.trim());
  }

  get hasCloud(): boolean {
    return Boolean(this.cloud?.isConfigured);
  }

  /** Abort in-flight local or cloud request */
  cancel(): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.cloud?.cancel();
  }

  /**
   * Single entry point. Prefer local (PrivateLM / Ollama / vLLM) when configured,
   * otherwise CloudClient. Matches Anima's fail-closed custom preference.
   */
  async complete(opts: {
    messages: ChatMessage[];
    imageBase64?: string;
    temperature?: number;
    maxTokens?: number;
    onToken?: (token: string) => void;
    signal?: AbortSignal;
    /** Force a backend for this call */
    forceBackend?: 'local' | 'cloud';
  }): Promise<InferenceResult> {
    const backend = this.resolveBackend(opts.forceBackend);

    if (backend === 'local') {
      return this.completeLocal(opts);
    }
    return this.completeCloud(opts);
  }

  private resolveBackend(force?: 'local' | 'cloud'): 'local' | 'cloud' {
    if (force) return force;
    if (this.config.backend === 'local') return 'local';
    if (this.config.backend === 'cloud') return 'cloud';
    // auto
    if (this.hasLocal) return 'local';
    if (this.hasCloud) return 'cloud';
    throw new Error(
      'InferenceService: no backend configured. Set localBaseUrl (PrivateLM/Ollama/vLLM) or cloud.apiKey.'
    );
  }

  // ─── Local / PrivateLM (OpenAI-compatible) ───────────────────────────────

  private async completeLocal(opts: {
    messages: ChatMessage[];
    imageBase64?: string;
    temperature?: number;
    maxTokens?: number;
    onToken?: (token: string) => void;
    signal?: AbortSignal;
  }): Promise<InferenceResult> {
    const base = (this.config.localBaseUrl || '').replace(/\/+$/, '');
    if (!base) {
      throw new Error('InferenceService: localBaseUrl is required for local backend');
    }

    const endpoint = `${base}/chat/completions`;
    const model = this.config.localModel || 'anima-chat';
    const ac = new AbortController();
    this.activeAbort = ac;
    if (opts.signal) {
      opts.signal.addEventListener('abort', () => ac.abort(), { once: true });
    }

    const messages = this.buildOpenAIMessages(opts.messages, opts.imageBase64);
    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: opts.temperature ?? this.config.temperature,
      max_tokens: opts.maxTokens ?? this.config.maxTokens,
      stream: Boolean(opts.onToken),
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: opts.onToken ? 'text/event-stream' : 'application/json',
    };
    if (this.config.localApiKey) {
      headers.Authorization = `Bearer ${this.config.localApiKey}`;
    }

    try {
      if (opts.onToken) {
        const text = await this.streamOpenAICompatible(endpoint, headers, body, opts.onToken, ac.signal);
        return {
          text,
          provider: 'local',
          model,
          failedOver: false,
          backend: 'local',
        };
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ac.signal,
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Local LLM ${res.status}: ${errText.slice(0, 400)}`);
      }

      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content ?? '';
      return {
        text,
        provider: 'local',
        model,
        failedOver: false,
        backend: 'local',
      };
    } finally {
      if (this.activeAbort === ac) this.activeAbort = null;
    }
  }

  // ─── CloudClient ─────────────────────────────────────────────────────────

  private async completeCloud(opts: {
    messages: ChatMessage[];
    imageBase64?: string;
    temperature?: number;
    maxTokens?: number;
    onToken?: (token: string) => void;
    signal?: AbortSignal;
  }): Promise<InferenceResult> {
    if (!this.cloud) {
      throw new Error('InferenceService: cloud backend not configured');
    }

    const text = await this.cloud.send({
      messages: opts.messages,
      imageBase64: opts.imageBase64,
      temperature: opts.temperature ?? this.config.temperature,
      maxTokens: opts.maxTokens ?? this.config.maxTokens,
      onToken: opts.onToken,
      signal: opts.signal,
    });

    if (text.startsWith('ERROR:')) {
      throw new Error(text);
    }

    return {
      text,
      provider: (this.cloud as any).config?.provider ?? 'cloud',
      model: (this.cloud as any).config?.model ?? 'unknown',
      failedOver: false,
      backend: 'cloud',
    };
  }

  // ─── Shared helpers ──────────────────────────────────────────────────────

  private buildOpenAIMessages(messages: ChatMessage[], imageBase64?: string): any[] {
    return messages.map((msg, i) => {
      const isLastUser =
        msg.role === 'user' && i === messages.length - 1 && imageBase64;
      if (isLastUser) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: msg.content },
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${imageBase64}` },
            },
          ],
        };
      }
      return { role: msg.role, content: msg.content };
    });
  }

  private async streamOpenAICompatible(
    endpoint: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
    onToken: (t: string) => void,
    signal: AbortSignal
  ): Promise<string> {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Local LLM stream ${res.status}: ${errText.slice(0, 400)}`);
    }
    if (!res.body) throw new Error('Local LLM returned no stream body');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    let finished = false;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') {
          finished = true;
          break;
        }
        try {
          const data = JSON.parse(payload);
          const delta =
            data.choices?.[0]?.delta?.content ??
            data.choices?.[0]?.message?.content ??
            '';
          if (delta) {
            full += delta;
            onToken(delta);
          }
        } catch {
          /* keep-alive */
        }
      }
      if (finished) break;
    }

    return full;
  }
}

/** Factory from Anima env (local + optional cloud BYOK) */
export function createInferenceServiceFromEnv(
  env: Record<string, string | undefined> =
    (globalThis as typeof globalThis & { process?: { env?: Record<string, string | undefined> } })
      .process?.env ?? {},
): InferenceService {
  const localBaseUrl =
    env.ANIMA_LOCAL_LLM_BASE_URL ||
    env.VLLM_BASE_URL ||
    env.OLLAMA_BASE_URL ||
    '';

  const cloudProvider = (env.ANIMA_CLOUD_PROVIDER || 'openrouter') as CloudProvider;
  const cloudKey =
    env.ANIMA_CLOUD_API_KEY ||
    env.OPENROUTER_API_KEY ||
    env.ANTHROPIC_API_KEY ||
    env.OPENAI_API_KEY ||
    '';

  const cloud: CloudClientConfig | undefined = cloudKey
    ? {
        provider: cloudProvider,
        apiKey: cloudKey,
        model: env.ANIMA_CLOUD_MODEL || defaultCloudModel(cloudProvider),
        baseUrl: env.ANIMA_CLOUD_BASE_URL,
        name: env.ANIMA_CLOUD_NAME,
      }
    : undefined;

  return new InferenceService({
    backend: (env.ANIMA_INFERENCE_BACKEND as InferenceBackend) || 'auto',
    localBaseUrl: localBaseUrl || undefined,
    localApiKey: env.ANIMA_LOCAL_LLM_API_KEY,
    localModel:
      env.ANIMA_OLLAMA_MODEL_STANDARD ||
      env.ANIMA_VLLM_MODEL_STANDARD ||
      'anima-chat',
    cloud,
  });
}

function defaultCloudModel(provider: CloudProvider): string {
  switch (provider) {
    case 'anthropic':
      return 'claude-sonnet-4-5';
    case 'google':
      return 'gemini-2.5-flash';
    case 'kimi':
      return 'moonshot-v1-8k';
    case 'deepseek':
      return 'deepseek-chat';
    case 'nvidia':
      return 'meta/llama-3.1-8b-instruct';
    case 'openrouter':
      return 'openai/gpt-4o-mini';
    default:
      return 'gpt-4o-mini';
  }
}