import crypto from "node:crypto";

import type { RulePack } from "./types.js";

/**
 * 规则包签名（v3 分发安全）：ed25519。
 * 签名对象是「去掉 signature 字段后的 canonical JSON」——
 * 这样签名本身不参与自己的计算。
 */

export function canonicalManifest(pack: RulePack): string {
  const { signature: _ignored, ...rest } = pack;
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

export function verifyPackSignature(pack: RulePack, publicKeyPem: string): boolean {
  if (!pack.signature) return false;
  try {
    const key = crypto.createPublicKey({ key: publicKeyPem, format: "pem", type: "spki" });
    const data = Buffer.from(canonicalManifest(pack), "utf8");
    const sig = Buffer.from(pack.signature.sig, "base64");
    return crypto.verify(null, data, key, sig);
  } catch {
    return false;
  }
}

/** 供打包方生成签名用（CLI 不暴露私钥操作）。 */
export function signPackManifest(pack: RulePack, privateKeyPem: string): string {
  const key = crypto.createPrivateKey({ key: privateKeyPem, format: "pem", type: "pkcs8" });
  const data = Buffer.from(canonicalManifest(pack), "utf8");
  return crypto.sign(null, data, key).toString("base64");
}
