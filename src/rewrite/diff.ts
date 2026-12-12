import type { Edit } from "../types/rules.js";

export function applyEdits(original: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => b.start - a.start);
  let out = original;
  for (const e of sorted) {
    out = out.slice(0, e.start) + e.newText + out.slice(e.end);
  }
  return out;
}

export function splitLines(text: string): string[] {
  return text.split("\n");
}

interface Op {
  kind: "keep" | "del" | "add";
  text: string;
}

function diffLines(a: string[], b: string[]): Op[] {
  // 先裁掉公共前后缀，DP 只在差异区里跑
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);

  const ops: Op[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ kind: "keep", text: a[i]! });

  const n = aMid.length;
  const m = bMid.length;
  if (n === 0 || m === 0) {
    for (const t of aMid) ops.push({ kind: "del", text: t });
    for (const t of bMid) ops.push({ kind: "add", text: t });
  } else {
    const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lcs[i]![j] =
          aMid[i] === bMid[j]
            ? lcs[i + 1]![j + 1]! + 1
            : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (aMid[i] === bMid[j]) {
        ops.push({ kind: "keep", text: aMid[i]! });
        i++;
        j++;
      } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
        ops.push({ kind: "del", text: aMid[i]! });
        i++;
      } else {
        ops.push({ kind: "add", text: bMid[j]! });
        j++;
      }
    }
    while (i < n) ops.push({ kind: "del", text: aMid[i++]! });
    while (j < m) ops.push({ kind: "add", text: bMid[j++]! });
  }

  for (let k = 0; k < suffix; k++) ops.push({ kind: "keep", text: a[a.length - suffix + k]! });
  return ops;
}

/** 从两段完整文本生成 unified diff（LLM 提案用：没有 Edit 列表）。 */
export function unifiedDiffBetween(
  file: string,
  original: string,
  newText: string,
  context = 3,
): string {
  const ops = diffLines(splitLines(original), splitLines(newText));

  // 标注旧行号 / 新行号
  let oldNo = 0;
  let newNo = 0;
  const items = ops.map((op) => {
    const oldLine = op.kind === "add" ? 0 : ++oldNo;
    const newLine = op.kind === "del" ? 0 : ++newNo;
    return { ...op, oldLine, newLine };
  });

  // 分块：变化点前后各留 context 行；相邻块间隔 <= 2*context 时合并
  const isChange = (idx: number) => items[idx]!.kind !== "keep";
  const blocks: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < items.length; i++) {
    if (!isChange(i)) continue;
    const from = Math.max(0, i - context);
    let to = Math.min(items.length - 1, i + context);
    let j = i + 1;
    while (j < items.length && j <= to + 2 * context + 1) {
      if (isChange(j)) {
        to = Math.min(items.length - 1, j + context);
      }
      j++;
    }
    const last = blocks[blocks.length - 1];
    if (last && from <= last.to + 1) {
      last.to = Math.max(last.to, to);
    } else {
      blocks.push({ from, to });
    }
    i = to;
  }

  const out: string[] = [`--- a/${file}`, `+++ b/${file}`];
  for (const block of blocks) {
    const slice = items.slice(block.from, block.to + 1);
    const oldNums = slice.filter((x) => x.kind !== "add").map((x) => x.oldLine);
    const newNums = slice.filter((x) => x.kind !== "del").map((x) => x.newLine);
    const oldStart = oldNums.length > 0 ? oldNums[0]! : 0;
    const newStart = newNums.length > 0 ? newNums[0]! : 0;
    out.push(`@@ -${oldStart},${oldNums.length} +${newStart},${newNums.length} @@`);
    for (const item of slice) {
      if (item.kind === "keep") out.push(" " + item.text);
      else if (item.kind === "del") out.push("-" + item.text);
      else out.push("+" + item.text);
    }
  }
  return out.join("\n") + "\n";
}

/**
 * 由编辑列表生成 unified diff：先应用编辑得到全文，再走行级 LCS。
 * 刻意不用「按编辑列表直接拼 hunk」的捷径 —— 编辑重叠上下文时会把
 * 同一处新增重复渲染（实测踩过）。
 */
export function unifiedDiff(
  file: string,
  original: string,
  edits: Edit[],
  context = 3,
): string {
  if (edits.length === 0) return "";
  const newText = applyEdits(original, edits);
  return unifiedDiffBetween(file, original, newText, context);
}
