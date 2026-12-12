import path from "node:path";

import { readSourceText, writeSourceText } from "../util/textio.js";
import type { VerifyKind } from "../types/rules.js";
import { commandChecks, structuralChecks, type VerifyInput, type VerifyReport } from "./verify.js";

/**
 * 补丁落盘流程（ADR-023）：**写入 → 命令验证 → 失败回滚**。
 *
 * 为什么不能「先验证后写入」：typecheck / test 看到的是磁盘上的代码，
 * 补丁不落盘它们验的就是旧文件 —— 实测一个语法完全损坏的补丁也能
 * 「typecheck 通过」。写入后验证、失败即回滚，最终态与「验证通过才写入」
 * 等价（失败时文件保持原样），但验证的对象是真实改动。
 */

export interface ApplyResult {
  ok: boolean;
  written: string[];
  rolledBack: string[];
  /** 结构检查（写入前）+ 命令检查（写入后）的合并结果 */
  report: VerifyReport;
  /** 磁盘内容与补丁基线不一致（TOCTOU）时的说明 */
  staleFiles: string[];
}

export function applyWithVerification(
  root: string,
  inputs: VerifyInput[],
  requires: VerifyKind[],
  verifyCommands: { typecheck?: string; test?: string },
): ApplyResult {
  // 1) TOCTOU 预检：磁盘必须仍等于补丁基线，否则拒绝（有人改过文件）
  const staleFiles: string[] = [];
  const originals: Array<{ abs: string; bom: boolean; text: string }> = [];
  for (const input of inputs) {
    const abs = path.join(root, input.file);
    let current: { text: string; bom: boolean };
    try {
      current = readSourceText(abs);
    } catch {
      staleFiles.push(input.file);
      continue;
    }
    if (current.text !== input.before) {
      staleFiles.push(input.file);
      continue;
    }
    originals.push({ abs, bom: current.bom, text: current.text });
  }
  if (staleFiles.length > 0) {
    return {
      ok: false,
      written: [],
      rolledBack: [],
      staleFiles,
      report: { ok: false, results: [] },
    };
  }

  // 2) 结构检查（文本比较，与磁盘无关）
  const structural = structuralChecks(inputs, requires);
  if (!structural.ok) {
    return { ok: false, written: [], rolledBack: [], staleFiles: [], report: structural };
  }

  // 3) 写入全部文件
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]!;
    const original = originals[i]!;
    writeSourceText(original.abs, { text: input.after, bom: original.bom });
  }

  // 4) 命令验证（此时磁盘上是补丁后代码 —— 这才是有效验证）
  const commands = commandChecks(root, requires, verifyCommands);
  const all = [...structural.results, ...commands.results];
  if (!commands.ok) {
    // 5) 失败回滚：文件恢复原样
    const rolledBack: string[] = [];
    for (let i = 0; i < inputs.length; i++) {
      const input = inputs[i]!;
      const original = originals[i]!;
      writeSourceText(original.abs, { text: original.text, bom: original.bom });
      rolledBack.push(input.file);
    }
    return { ok: false, written: [], rolledBack, staleFiles: [], report: { ok: false, results: all } };
  }

  return {
    ok: true,
    written: inputs.map((i) => i.file),
    rolledBack: [],
    staleFiles: [],
    report: { ok: true, results: all },
  };
}
