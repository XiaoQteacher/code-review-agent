import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileAllPacks, loadRulePacks } from "../src/rulepacks/loader.js";
import { signPackManifest } from "../src/rulepacks/signature.js";
import { RulePackSchema } from "../src/rulepacks/types.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rulepacks-test-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function writePack(pack: unknown): void {
  const dir = path.join(tmp, "rulepacks");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "p.json"), JSON.stringify(pack, null, 2), "utf8");
}

const forbidPack = {
  name: "t",
  version: "1.0.0",
  languages: ["ts"],
  rules: [
    {
      id: "no-external",
      category: "security",
      severity: "high",
      impact: "禁止 external/ 前缀导入",
      fixability: "manual",
      match: { kind: "forbid-import-prefix", prefix: "external/" },
    },
  ],
};

const factsFor = (file: string, language: string, specifier: string) =>
  ({
    files: [{ path: file, language, hash: "h", lines: 1, isTest: false, dir: "", afterImportsOffset: 0 }],
    modules: [{ from: file, to: specifier, specifier, file, line: 3 }],
    symbols: [],
    externalCalls: [],
    linters: [],
    conventions: [],
    numericLiterals: [],
    anyUsages: [],
    awaitSites: [],
  }) as never;

describe("规则包链路（T-16/H6、H7、M3）", () => {
  it("forbid-import-prefix 现在会报告（此前 148/149 行自相矛盾恒为空）", () => {
    writePack(forbidPack);
    const { rules } = compileAllPacks(tmp);
    expect(rules.length).toBe(1);
    const out = rules[0]!.detect({ facts: factsFor("a.ts", "ts", "external/x"), root: tmp, config: {} as never });
    expect(out.length).toBe(1);
    const clean = rules[0]!.detect({ facts: factsFor("a.ts", "ts", "./local"), root: tmp, config: {} as never });
    expect(clean.length).toBe(0);
  });

  it("languages 过滤生效：包声明 py 时 ts 文件的发现被过滤", () => {
    writePack({ ...forbidPack, languages: ["py"] });
    const { rules } = compileAllPacks(tmp);
    const onTs = rules[0]!.detect({ facts: factsFor("a.ts", "ts", "external/x"), root: tmp, config: {} as never });
    const onPy = rules[0]!.detect({ facts: factsFor("a.py", "py", "external/x"), root: tmp, config: {} as never });
    expect(onTs.length).toBe(0);
    expect(onPy.length).toBe(1);
  });

  it("require-import-prefix 正反例：相对路径报、目标前缀不报", () => {
    writePack({
      ...forbidPack,
      rules: [
        {
          id: "need-alias",
          category: "maintainability",
          severity: "low",
          impact: "必须使用 @/ 前缀",
          fixability: "manual",
          match: { kind: "require-import-prefix", prefix: "@/"},
        },
      ],
    });
    const { rules } = compileAllPacks(tmp);
    const bad = rules[0]!.detect({ facts: factsFor("a.ts", "ts", "./util"), root: tmp, config: {} as never });
    const good = rules[0]!.detect({ facts: factsFor("a.ts", "ts", "@/util"), root: tmp, config: {} as never });
    expect(bad.length).toBe(1);
    expect(good.length).toBe(0);
  });

  it("签名包：有公钥才生效；无公钥按签名纪律排除（不再静默）", () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const pubPem = publicKey.export({ type: "spki", format: "pem" }) as string;
    const privPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    const sig = signPackManifest(forbidPack as never, privPem);
    writePack({ ...forbidPack, signature: { alg: "ed25519", keyId: "k1", sig } });

    expect(loadRulePacks(tmp, pubPem)[0]!.signatureStatus).toBe("verified");
    expect(loadRulePacks(tmp)[0]!.signatureStatus).toBe("unverified");
    const other = crypto.generateKeyPairSync("ed25519");
    const wrongPem = other.publicKey.export({ type: "spki", format: "pem" }) as string;
    expect(loadRulePacks(tmp, wrongPem)[0]!.signatureStatus).toBe("unverified");

    expect(compileAllPacks(tmp, pubPem).rules.length).toBe(1);
    expect(compileAllPacks(tmp).rules.length).toBe(0);
    expect(compileAllPacks(tmp, wrongPem).rules.length).toBe(0);

    // 省略可选 fixability（schema 有 default）的包：必须签「落盘原始对象」，
    // loader 也按 raw 验签；若像旧用法那样签 zod 解析后的对象（含默认值），验签应失败。
    const { fixability: _omitted, ...ruleWithoutFixability } = forbidPack.rules[0]!;
    void _omitted;
    const rawWithoutDefault = { ...forbidPack, rules: [ruleWithoutFixability] };
    const signRaw = signPackManifest(rawWithoutDefault, privPem);
    writePack({ ...rawWithoutDefault, signature: { alg: "ed25519", keyId: "k1", sig: signRaw } });
    expect(loadRulePacks(tmp, pubPem)[0]!.signatureStatus).toBe("verified");
    expect(compileAllPacks(tmp, pubPem).rules.length).toBe(1);

    const parsedWithDefault = RulePackSchema.parse(rawWithoutDefault);
    const signParsed = signPackManifest(parsedWithDefault, privPem);
    writePack({ ...rawWithoutDefault, signature: { alg: "ed25519", keyId: "k1", sig: signParsed } });
    expect(loadRulePacks(tmp, pubPem)[0]!.signatureStatus).toBe("unverified");
  });
});
