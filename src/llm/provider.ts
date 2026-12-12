/**
 * LLM 提案层的模型接入（ADR-011：本地优先，云端需显式开启）。
 *
 * 隐私纪律：
 * - allowRemote 不为 true 时 resolveProvider 返回 null —— 默认不出网。
 * - API key 只从环境变量读取，配置里存的是**变量名**，绝不存值、绝不打印。
 */

export interface LlmMessage {
  role: "system" | "user";
  content: string;
}

export interface LlmProvider {
  readonly name: string;
  complete(messages: LlmMessage[]): Promise<string>;
}

export interface LlmConfig {
  /** OpenAI 兼容端点（如 https://api.openai.com/v1 或本地 ollama） */
  endpoint?: string;
  model?: string;
  /** 存放 API key 的环境变量**名**，不是 key 本身 */
  envKey?: string;
  /** 必须显式为 true 才会出网 */
  allowRemote?: boolean;
}

export function resolveProvider(
  cfg: LlmConfig | undefined,
  env: Record<string, string | undefined> = process.env,
): LlmProvider | null {
  if (!cfg || cfg.allowRemote !== true) return null;
  if (!cfg.endpoint || !cfg.model || !cfg.envKey) return null;
  const apiKey = env[cfg.envKey];
  if (!apiKey) return null;
  return new OpenAiCompatibleProvider(cfg.endpoint, cfg.model, apiKey);
}

class OpenAiCompatibleProvider implements LlmProvider {
  readonly name = "openai-compatible";
  private readonly endpoint: string;
  private readonly model: string;
  private readonly apiKey: string;

  constructor(endpoint: string, model: string, apiKey: string) {
    this.endpoint = endpoint.replace(/\/+$/, "");
    this.model = model;
    this.apiKey = apiKey;
  }

  async complete(messages: LlmMessage[]): Promise<string> {
    const res = await fetch(`${this.endpoint}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({ model: this.model, messages, temperature: 0 }),
    });
    if (!res.ok) {
      throw new Error(`LLM 端点返回 ${res.status}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? "";
  }
}
