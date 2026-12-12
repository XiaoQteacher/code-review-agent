import fs from "node:fs";
import path from "node:path";
import { readSourceText } from "../../util/textio.js";

import type { ProjectFacts } from "../../types/facts.js";
import type { Edit } from "../../types/rules.js";
import { magicNumberGates } from "../../rules/builtin/magic-number.js";

function toUpperSnake(name: string): string {
  const cleaned = name
    .split(".")
    .pop()!
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
  return /^[0-9]/.test(cleaned) ? `N_${cleaned}` : cleaned || "MAGIC";
}

/**
 * 确定性改法：把魔法数字提取为具名常量。
 *
 * 两条纪律：
 * 1. **门槛与规则同源**（magicNumberGates）—— 规则不报的数值，这里绝不改。
 *    否则会把布局数值一起改掉，那是把噪音从报告搬进代码。
 * 2. 插入点取「import 语句所在行的行尾」而不是语句末尾 —— 语句末尾会把
 *    同行的行尾注释（如 # noqa: E402）劈成两半。
 */
export function proposeMagicNumberFix(root: string, facts: ProjectFacts): Map<string, Edit[]> {
  const byFile = new Map<string, Edit[]>();
  // 同一文件同一数值只提一个常量（改一处漏一处的风险正是由「同值多处」而来）
  const nameByValue = new Map<string, Map<string, string>>();

  for (const lit of facts.numericLiterals) {
    if (!magicNumberGates(lit)) continue;

    const fileFact = facts.files.find((f) => f.path === lit.file);
    if (!fileFact) continue;

    let perFile = nameByValue.get(lit.file);
    if (!perFile) {
      perFile = new Map<string, string>();
      nameByValue.set(lit.file, perFile);
    }
    let name = perFile.get(lit.value);
    if (!name) {
      const used = new Set(perFile.values());
      const base = toUpperSnake(lit.contextName ?? "magic");
      name = base;
      let n = 2;
      while (used.has(name)) {
        name = `${base}_${n++}`;
      }
      perFile.set(lit.value, name);
    }

    const edits = byFile.get(lit.file) ?? [];
    edits.push({
      file: lit.file,
      start: lit.start,
      end: lit.end,
      newText: name,
      note: `用常量 ${name} 替换魔法数字 ${lit.value}`,
    });
    byFile.set(lit.file, edits);
  }

  // 每个文件追加常量声明块（插到 import 行的行尾之后）
  for (const [file, edits] of byFile) {
    const fileFact = facts.files.find((f) => f.path === file);
    if (!fileFact) continue;
    const abs = path.join(root, file);
    let text = "";
    try {
      text = readSourceText(abs).text;
    } catch {
      continue;
    }
    // 锚点 > 0 时落到行尾（不吞行尾注释）；锚点为 0 时**就插在文件开头** ——
    // 顺延到「第一行行尾」会把常量插进首行的函数/类体里（实测踩过）。
    let insertAt = fileFact.afterImportsOffset;
    if (insertAt > 0) {
      const nl = text.indexOf("\n", insertAt);
      insertAt = nl >= 0 ? nl + 1 : text.length;
    }

    const isPython = file.endsWith(".py");
    const decls: string[] = [];
    const seen = new Set<string>();
    for (const lit of facts.numericLiterals) {
      if (lit.file !== file) continue;
      if (!magicNumberGates(lit)) continue;
      const name = nameByValue.get(file)?.get(lit.value);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      decls.push(isPython ? `${name} = ${lit.value}` : `const ${name} = ${lit.value};`);
    }
    if (decls.length === 0) continue;
    edits.push({
      file,
      start: insertAt,
      end: insertAt,
      newText: `${decls.join("\n")}\n\n`,
      note: "提取常量",
    });
  }

  return byFile;
}
