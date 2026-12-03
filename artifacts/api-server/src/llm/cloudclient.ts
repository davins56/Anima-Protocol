/**
 * Multi-provider cloud LLM client — ported from PrivateLM CloudService.
 * OpenAI-compatible + Anthropic Messages + Google Gemini.
 * Designed to drop into Anima Protocol's API layer.
 */

export type CloudProvider =
  | 'openai'
  | 'openrouter'
  | 'anthropic'
  | 'google'
  | 'kimi'
  | 'deepseek'
  | 'nvidia'
  | 'custom';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface CloudClientConfig {
  provider: CloudProvider;
  apiKey: string;
  model: string;
  /** Required for provider === 'custom' */
  baseUrl?: string;
  /** Optional display name for custom */
  name?: string;
  temperature?: number;
  maxTokens?: number;
  /** Connect timeout ms (default 30s) */
  connectTimeoutMs?: number;
  /** Response / stream idle timeout ms (default 120s / 60s) */
  responseTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
}

export interface SendOptions {
  messages: ChatMessage[];
  imageBase64?: string; // JPEG preferred
  temperature?: number;
  maxTokens?: number;
  /** Called with each token/delta when streaming is available */
  onToken?: (token: string) => void;
  signal?: AbortSignal;
}

const DEFAULTS = {
  temperature: 0.7,
  maxTokens: 2048,
  connectTimeoutMs: 30_000,
  responseTimeoutMs: 120_000,
  streamIdleTimeoutMs: 60_000,
};

const ENDPOINTS: Record<Exclude<CloudProvider, 'custom' | 'google'>, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages',
  kimi: 'https://api.moonshot.ai/v1/chat/completions',
  deepseek: 'https://api.deepseek.com/v1/chat/completions',
  nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
};

const OPENAI_COMPATIBLE: CloudProvider[] = [
  'openai',
  'openrouter',
  'kimi',
  'deepseek',
  'nvidia',
  'custom',
];

export class CloudClient {
  private config: Required<
    Pick<
      CloudClientConfig,
      | 'provider'
      | 'apiKey'
      | 'model'
      | 'temperature'
      | 'maxTokens'
      | 'connectTimeoutMs'
      | 'responseTimeoutMs'
      | 'streamIdleTimeoutMs'
    >
  > &
    Pick<CloudClientConfig, 'baseUrl' | 'name'>;

  private activeAbort: AbortController | null = null;

  constructor(cfg: CloudClientConfig) {
    this.config = {
      ...DEFAULTS,
      ...cfg,
      temperature: cfg.temperature ?? DEFAULTS.temperature,
      maxTokens: cfg.maxTokens ?? DEFAULTS.maxTokens,
      connectTimeoutMs: cfg.connectTimeoutMs ?? DEFAULTS.connectTimeoutMs,
      responseTimeoutMs: cfg.responseTimeoutMs ?? DEFAULTS.responseTimeoutMs,
      streamIdleTimeoutMs:
        cfg.streamIdleTimeoutMs ?? DEFAULTS.streamIdleTimeoutMs,
    };

    if (cfg.provider === 'custom' && !cfg.baseUrl?.trim()) {
      throw new Error('CloudClient: baseUrl is required for provider "custom"');
    }
  }

  get isConfigured(): boolean {
    if (!this.config.apiKey) return false;
    if (this.config.provider === 'custom') {
      return Boolean(this.config.baseUrl && this.config.model);
    }
    return true;
  }

  get provider(): CloudProvider {
    return this.config.provider;
  }

  get model(): string {
    return this.config.model;
  }

  /** Abort any in-flight stream / request */
  cancel(): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
  }

  async send(opts: SendOptions): Promise<string> {
    if (!this.isConfigured) {
      return `ERROR: No API key configured for ${this.config.provider}.`;
    }

    const { onToken } = opts;
    const canStream =
      Boolean(onToken) && OPENAI_COMPATIBLE.includes(this.config.provider);

    try {
      if (canStream) {
        return await this.streamOpenAICompatible(opts);
      }

      switch (this.config.provider) {
        case 'anthropic':
          return await this.sendAnthropic(opts);
        case 'google':
          return await this.sendGoogle(opts);
        case 'openai':
        case 'openrouter':
        case 'kimi':
        case 'deepseek':
        case 'nvidia':
        case 'custom':
          return await this.sendOpenAICompatible(opts);
        default:
          return `ERROR: Unsupported provider ${this.config.provider}`;
      }
    } catch (e: any) {
      if (e?.name === 'AbortError' || e?.name === 'TimeoutError') {
        return `ERROR: ${this.providerLabel()} timed out or was cancelled.`;
      }
      return `ERROR: Cloud API request failed — ${e?.message ?? e}`;
    }
  }

  // ─── OpenAI-compatible (OpenAI / OpenRouter / Kimi / DeepSeek / NVIDIA / custom)

  private getOpenAIEndpoint(): string {
    if (this.config.provider === 'custom') {
      const base = (this.config.baseUrl || '').replace(/\/+$/, '');
      return `${base}/chat/completions`;
    }
    return ENDPOINTS[this.config.provider as keyof typeof ENDPOINTS];
  }

  private buildOpenAIMessages(
    messages: ChatMessage[],
    imageBase64?: string
  ): any[] {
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
              image_url: {
                url: `data:image/jpeg;base64,${imageBase64}`,
              },
            },
          ],
        };
      }
      return { role: msg.role, content: msg.content };
    });
  }

  private extraHeaders(): Record<string, string> {
    if (this.config.provider === 'openrouter') {
      return {
        'HTTP-Referer': 'https://anima-protocol.com',
        'X-Title': 'Anima Protocol',
      };
    }
    return {};
  }

  private async sendOpenAICompatible(opts: SendOptions): Promise<string> {
    const endpoint = this.getOpenAIEndpoint();
    const body = {
      model: this.config.model,
      messages: this.buildOpenAIMessages(opts.messages, opts.imageBase64),
      temperature: opts.temperature ?? this.config.temperature,
      max_tokens: opts.maxTokens ?? this.config.maxTokens,
    };

    const res = await this.fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
          ...this.extraHeaders(),
        },
        body: JSON.stringify(body),
        signal: opts.signal,
      },
      this.config.responseTimeoutMs
    );

    if (!res.ok) {
      const text = await res.text();
      return `ERROR: ${this.providerLabel()} returned ${res.status} — ${text}`;
    }

    const data = await res.json();
    return data?.choices?.[0]?.message?.content ?? '';
  }

  private async streamOpenAICompatible(opts: SendOptions): Promise<string> {
    const endpoint = this.getOpenAIEndpoint();
    const ac = new AbortController();
    this.activeAbort = ac;

    if (opts.signal) {
      opts.signal.addEventListener('abort', () => ac.abort(), { once: true });
    }

    const body = {
      model: this.config.model,
      messages: this.buildOpenAIMessages(opts.messages, opts.imageBase64),
      temperature: opts.temperature ?? this.config.temperature,
      max_tokens: opts.maxTokens ?? this.config.maxTokens,
      stream: true,
    };

    try {
      const res = await this.fetchWithTimeout(
        endpoint,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.config.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...this.extraHeaders(),
          },
          body: JSON.stringify(body),
          signal: ac.signal,
        },
        this.config.connectTimeoutMs
      );

      if (!res.ok) {
        const text = await res.text();
        return `ERROR: ${this.providerLabel()} returned ${res.status} — ${text}`;
      }

      if (!res.body) {
        return `ERROR: ${this.providerLabel()} returned no stream body.`;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let full = '';
      let finished = false;
      let streamError: string | null = null;
      // Idle timeout: a stalled reader.read() never resolves, so abort the
      // request (which rejects the read) when no bytes arrive in time.
      let idleTimer: ReturnType<typeof setTimeout> | undefined;
      const armIdle = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => ac.abort(), this.config.streamIdleTimeoutMs);
      };
      armIdle();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          armIdle();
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

            let data: any;
            try {
              data = JSON.parse(payload);
            } catch {
              continue;
            }

            if (data.error) {
              streamError =
                typeof data.error === 'object'
                  ? data.error.message || data.error.code || String(data.error)
                  : String(data.error);
              break;
            }

            const delta =
              data.choices?.[0]?.delta?.content ??
              data.choices?.[0]?.message?.content ??
              '';
            if (delta) {
              full += delta;
              opts.onToken?.(delta);
            }
          }

          if (finished || streamError) break;
        }
      } finally {
        if (idleTimer) clearTimeout(idleTimer);
        if (finished || streamError) reader.cancel().catch(() => {});
      }

      if (streamError) {
        return full
          ? `${full}\n\n⚠️ ${this.providerLabel()} stopped with an error: ${streamError}`
          : `ERROR: ${this.providerLabel()} stream error — ${streamError}`;
      }
      if (!full) {
        return `ERROR: ${this.providerLabel()} returned an empty response.`;
      }
      if (!finished) {
        return `${full}\n\n⚠️ The response was cut off before it finished.`;
      }
      return full;
    } finally {
      if (this.activeAbort === ac) this.activeAbort = null;
    }
  }

  // ─── Anthropic Messages API

  private async sendAnthropic(opts: SendOptions): Promise<string> {
    let system: string | undefined;
    const apiMessages: any[] = [];

    for (let i = 0; i < opts.messages.length; i++) {
      const msg = opts.messages[i];
      if (msg.role === 'system') {
        // Keep every system block (persona + mind packing), not just the last.
        system = system ? `${system}\n\n${msg.content}` : msg.content;
        continue;
      }

      const isLastUser =
        msg.role === 'user' &&
        i === opts.messages.length - 1 &&
        opts.imageBase64;

      if (isLastUser) {
        apiMessages.push({
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/jpeg',
                data: opts.imageBase64,
              },
            },
            { type: 'text', text: msg.content },
          ],
        });
      } else {
        apiMessages.push({ role: msg.role, content: msg.content });
      }
    }

    const body: any = {
      model: this.config.model,
      messages: apiMessages,
      max_tokens: opts.maxTokens ?? this.config.maxTokens,
      temperature: opts.temperature ?? this.config.temperature,
    };
    if (system) body.system = system;

    const res = await this.fetchWithTimeout(
      ENDPOINTS.anthropic,
      {
        method: 'POST',
        headers: {
          'x-api-key': this.config.apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: opts.signal,
      },
      this.config.responseTimeoutMs
    );

    if (!res.ok) {
      const text = await res.text();
      return `ERROR: Anthropic returned ${res.status} — ${text}`;
    }

    const data = await res.json();
    const content = data?.content;
    if (Array.isArray(content) && content.length > 0) {
      return content[0].text ?? '';
    }
    return '';
  }

  // ─── Google Gemini

  private async sendGoogle(opts: SendOptions): Promise<string> {
    // PrivateLM flattens history into a single contents block.
    // For production Anima you may want true multi-turn contents later.
    const parts: any[] = opts.messages.map((m) => ({
      text: `${m.role}: ${m.content}`,
    }));

    if (opts.imageBase64) {
      parts.push({
        inline_data: {
          mime_type: 'image/jpeg',
          data: opts.imageBase64,
        },
      });
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.config.model}:generateContent`;

    const res = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.config.apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: opts.temperature ?? this.config.temperature,
            maxOutputTokens: opts.maxTokens ?? this.config.maxTokens,
          },
        }),
        signal: opts.signal,
      },
      this.config.responseTimeoutMs
    );

    if (!res.ok) {
      const text = await res.text();
      return `ERROR: Google returned ${res.status} — ${text}`;
    }

    const data = await res.json();
    const candidates = data?.candidates;
    if (Array.isArray(candidates) && candidates.length > 0) {
      const contentParts = candidates[0]?.content?.parts ?? [];
      return contentParts.map((p: any) => p.text ?? '').join('');
    }
    return '';
  }

  // ─── helpers

  private providerLabel(): string {
    switch (this.config.provider) {
      case 'openrouter':
        return 'OpenRouter';
      case 'anthropic':
        return 'Anthropic';
      case 'google':
        return 'Google';
      case 'kimi':
        return 'Kimi';
      case 'deepseek':
        return 'DeepSeek';
      case 'nvidia':
        return 'NVIDIA NIM';
      case 'custom':
        return this.config.name || 'Custom API';
      default:
        return 'OpenAI';
    }
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number
  ): Promise<Response> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);

    if (init.signal) {
      init.signal.addEventListener('abort', () => ac.abort(), { once: true });
    }

    try {
      return await fetch(url, { ...init, signal: ac.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Convenience factory from env-style config */
export function createCloudClientFromEnv(env: {
  ANIMA_CLOUD_PROVIDER?: string;
  ANIMA_CLOUD_API_KEY?: string;
  ANIMA_CLOUD_MODEL?: string;
  ANIMA_CLOUD_BASE_URL?: string;
}): CloudClient | null {
  const provider = (env.ANIMA_CLOUD_PROVIDER || 'openrouter') as CloudProvider;
  const apiKey = env.ANIMA_CLOUD_API_KEY;
  if (!apiKey) return null;

  return new CloudClient({
    provider,
    apiKey,
    model: env.ANIMA_CLOUD_MODEL || defaultModel(provider),
    baseUrl: env.ANIMA_CLOUD_BASE_URL,
  });
}

function defaultModel(provider: CloudProvider): string {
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