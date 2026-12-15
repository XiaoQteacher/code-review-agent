/**
 * LLM 提案层的模型接入（ADR-011 + 2026-12-15 安全修正 T-15/H5）。
 *
 * 隐私与信任边界：
 * - 配置**只来自环境变量（用户侧可信来源）**，绝不读被审仓库的 .reviewrc ——
 *   否则恶意仓库可指定 endpoint+envKey，把本机任意环境变量经 Bearer 外发。
 * - CODE_REVIEW_ALLOW_REMOTE 不为 1/true 时返回 null —— 默认不出网。
 * - key 只从环境变量读，CODE_REVIEW_LLM_ENV_KEY 存的是**变量名**，且必须符合密钥命名白名单。
 */

export interface LlmMessage {
  role: "system" | "user";
  content: string;
}

export interface LlmProvider {
  readonly name: string;
  complete(messages: LlmMessage[]): Promise<string>;
}

/** 密钥变量命名白名单：必须以 _KEY / _TOKEN / _SECRET 结尾，防指向任意环境变量 */
const ENV_KEY_RE = /^[A-Za-z][A-Za-z0-9]*(_[A-Za-z0-9]+)*_(KEY|TOKEN|SECRET)$/;

export function resolveProvider(
  env: Record<string, string | undefined> = process.env,
): LlmProvider | null {
  const flag = env.CODE_REVIEW_ALLOW_REMOTE ?? "";
  if (flag !== "1" && flag !== "true") return null;
  const endpoint = env.CODE_REVIEW_LLM_ENDPOINT;
  const model = env.CODE_REVIEW_LLM_MODEL;
  const envKey = env.CODE_REVIEW_LLM_ENV_KEY;
  if (!endpoint || !model || !envKey) return null;
  if (!ENV_KEY_RE.test(envKey)) return null;
  const apiKey = env[envKey];
  if (!apiKey) return null;
  return new OpenAiCompatibleProvider(endpoint, model, apiKey);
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
