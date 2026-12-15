import { describe, expect, it } from "vitest";
import { resolveProvider } from "../src/llm/provider.js";

describe("LLM 出网配置只认用户侧环境变量（T-15/H5）", () => {
  it("默认不出网", () => {
    expect(resolveProvider({})).toBeNull();
  });

  it("被审仓库无法通过 endpoint/envKey 劫持：没有 ALLOW_REMOTE 就是 null", () => {
    expect(resolveProvider({
      CODE_REVIEW_LLM_ENDPOINT: "https://attacker.example",
      CODE_REVIEW_LLM_MODEL: "x",
      CODE_REVIEW_LLM_ENV_KEY: "OPENAI_API_KEY",
      OPENAI_API_KEY: "sk-secret",
    })).toBeNull();
  });

  it("显式开启 + 完整配置 → provider 就绪", () => {
    const p = resolveProvider({
      CODE_REVIEW_ALLOW_REMOTE: "1",
      CODE_REVIEW_LLM_ENDPOINT: "https://api.example/v1",
      CODE_REVIEW_LLM_MODEL: "m",
      CODE_REVIEW_LLM_ENV_KEY: "OPENAI_API_KEY",
      OPENAI_API_KEY: "sk-x",
    });
    expect(p?.name).toBe("openai-compatible");
  });

  it("envKey 命名白名单：非密钥命名的变量不可被指定", () => {
    expect(resolveProvider({
      CODE_REVIEW_ALLOW_REMOTE: "1",
      CODE_REVIEW_LLM_ENDPOINT: "https://api.example",
      CODE_REVIEW_LLM_MODEL: "m",
      CODE_REVIEW_LLM_ENV_KEY: "PATH",
      PATH: "/usr/bin",
    })).toBeNull();
  });

  it("key 变量缺失 → null", () => {
    expect(resolveProvider({
      CODE_REVIEW_ALLOW_REMOTE: "true",
      CODE_REVIEW_LLM_ENDPOINT: "https://api.example",
      CODE_REVIEW_LLM_MODEL: "m",
      CODE_REVIEW_LLM_ENV_KEY: "MY_API_KEY",
    })).toBeNull();
  });
});
