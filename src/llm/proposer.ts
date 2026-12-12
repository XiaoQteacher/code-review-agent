import type { ProjectFacts } from "../types/facts.js";
import type { Finding, VerifyKind } from "../types/rules.js";
import type { LlmMessage, LlmProvider } from "./provider.js";

/**
 * LLM 修复提案（v1）。
 *
 * 两条纪律：
 * 1. **最小必要片段**：只把发现周边的代码发出去，不发全仓库（ADR-011）。
 * 2. **提案不等于改法**：LLM 给的只是候选，必须过框架统一验证
 *    （api-diff + typecheck + test）才允许写盘 —— skipped 不算通过。
 *
 * 注意验证组合与确定性改法不同：语义改动（补错误处理等）**不能**用
 * ast-equivalence（结构等价会把合法的语义改动判死），安全网是
 * 「公开 API 不变 + 编译 + 测试」。
 */

export const LLM_VERIFY: VerifyKind[] = ["api-diff", "typecheck", "test"];

const SNIPPET_CONTEXT_LINES = 30;

export interface LlmProposal {
  findingId: string;
  /** 修改后的完整文件内容；解析不出来为 null */
  after: string | null;
  raw: string;
  promptChars: number;
}

export function buildPrompt(
  finding: Finding,
  facts: ProjectFacts,
  sourceLines: string[],
  language: string,
): LlmMessage[] {
  const start = Math.max(1, finding.range.start.line - SNIPPET_CONTEXT_LINES);
  const end = Math.min(sourceLines.length, finding.range.start.line + SNIPPET_CONTEXT_LINES);
  const snippet = sourceLines
    .slice(start - 1, end)
    .map((text, i) => `${start + i}: ${text}`)
    .join("\n");
  const symbols = facts.symbols
    .filter((s) => s.file === finding.file)
    .slice(0, 20)
    .map((s) => `${s.kind} ${s.name}（${s.lines} 行，被引用 ${s.callSites} 处）`)
    .join("；");

  const system =
    "你是严格的代码修复引擎。只做解决所述问题的最小改动，保持公开 API 不变。" +
    "输出修改后的**完整文件内容**，放在 ```begin-file 与 ```end-file 之间，" +
    "不要输出任何其它解释文字。";
  const user = [
    `语言：${language}　文件：${finding.file}`,
    `问题：${finding.impact}`,
    `证据：${finding.evidence.map((e) => `${e.source}（${e.note}）`).join("；")}`,
    `该文件符号摘要：${symbols || "（无）"}`,
    "",
    `文件片段（第 ${start}-${end} 行）：`,
    "```" + language,
    snippet,
    "```",
    "",
    "请输出修复后的完整文件内容。",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

export function parseFullFile(text: string): string | null {
  const m = /```begin-file\s*\n([\s\S]*?)\n```end-file/.exec(text);
  return m ? m[1]! + "\n" : null;
}

export async function proposeLlmFix(
  provider: LlmProvider,
  finding: Finding,
  facts: ProjectFacts,
  sourceLines: string[],
  language: string,
): Promise<LlmProposal> {
  const messages = buildPrompt(finding, facts, sourceLines, language);
  const raw = await provider.complete(messages);
  return {
    findingId: finding.id,
    after: parseFullFile(raw),
    raw,
    promptChars: messages.reduce((n, m) => n + m.content.length, 0),
  };
}
