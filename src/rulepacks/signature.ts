import crypto from "node:crypto";

import type { RulePack } from "./types.js";

/**
 * 规则包签名（v3 分发安全）：ed25519。
 *
 * 签名与验签的同一纪律：对象都是**将要落盘/已落盘的原始 manifest**
 * （去掉 signature 字段后的 canonical JSON），而不是 zod 解析后的对象 ——
 * zod 会补默认值（如 fixability），签 parsed 而文件里省略该字段时验签必失败。
 */

export function canonicalManifest(pack: object): string {
  const { signature: _ignored, ...rest } = pack as Record<string, unknown>;
  void _ignored;
  // 稳定序列化：键按字典序
  return JSON.stringify(sortDeep(rest));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/**
 * 验签对象优先用原始 JSON 负载（去 signature 后的 canonical）：
 * zod 解析会补默认值（如 fixability），对解析后的对象验签会把「合法但省略默认字段的签名包」误判失败。
 */
export function verifyPackSignature(pack: RulePack, publicKeyPem: string, rawPayload?: unknown): boolean {
  if (!pack.signature) return false;
  try {
    const key = crypto.createPublicKey({ key: publicKeyPem, format: "pem", type: "spki" });
    const target = rawPayload && typeof rawPayload === "object" ? rawPayload : pack;
    const data = Buffer.from(canonicalManifest(target), "utf8");
    const sig = Buffer.from(pack.signature.sig, "base64");
    return crypto.verify(null, data, key, sig);
  } catch {
    return false;
  }
}

/**
 * 供打包方生成签名用（CLI 不暴露私钥操作）。
 * `manifest` 必须传**即将写入 JSON 文件的原始对象**（未经 zod 解析补默认值），
 * 否则与 loader 的 raw 验签对象不一致，签名会被判 unverified。
 */
export function signPackManifest(manifest: object, privateKeyPem: string): string {
  const key = crypto.createPrivateKey({ key: privateKeyPem, format: "pem", type: "pkcs8" });
  const data = Buffer.from(canonicalManifest(manifest), "utf8");
  return crypto.sign(null, data, key).toString("base64");
}
