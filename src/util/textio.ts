import fs from "node:fs";

/**
 * 改写通道的文件 IO：偏移量体系一律基于**无 BOM 文本**。
 *
 * ts-morph 的 getStart() 不计 BOM，而 fs.readFileSync(utf8) 保留 U+FEFF ——
 * 不统一剥掉的话，带 BOM 的文件所有编辑偏移整体右移 1（实测：n > 3600
 * 被改成 n >MAGIC0）。写回时把 BOM 原样还原，不改变文件原貌。
 */

export interface SourceText {
  /** 无 BOM 的正文 */
  text: string;
  /** 原文件是否带 BOM */
  bom: boolean;
}

export function readSourceText(absPath: string): SourceText {
  const raw = fs.readFileSync(absPath, "utf8");
  return raw.startsWith("\uFEFF")
    ? { text: raw.slice(1), bom: true }
    : { text: raw, bom: false };
}

export function writeSourceText(absPath: string, source: SourceText): void {
  fs.writeFileSync(absPath, (source.bom ? "\uFEFF" : "") + source.text, "utf8");
}
