import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { Finding } from "./types/rules.js";
import { readSourceLines } from "./util/source.js";

const IGNORE_RE = /review-ignore:\s*([A-Za-z0-9@/_-]+)/;

export interface IgnoreEntry {
  ruleId: string;
  file: string;
  line: number;
  reason: string;
}

/** 扫描源码注释里的 review-ignore 抑制标记。 */
export function collectInlineIgnores(root: string, files: string[]): IgnoreEntry[] {
  const out: IgnoreEntry[] = [];
  for (const rel of files) {
    const lines = readSourceLines(root, rel);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const m = IGNORE_RE.exec(line);
      if (!m) continue;
      const codePart = line.slice(0, m.index);
      const hasCode = codePart.trim().length > 0 && !codePart.trim().startsWith("//") && !codePart.trim().startsWith("*");
      let targetLine = i + 1;
      if (!hasCode) {
        for (let j = i + 1; j < lines.length; j++) {
          const t = lines[j]!.trim();
          if (t.length === 0) continue;
          if (t.startsWith("//") || t.startsWith("*")) continue;
          targetLine = j + 1;
          break;
        }
      }
      const reason = line.slice(m.index + m[0].length).replace(/^\s*[-·:：]?\s*/, "").trim();
      out.push({ ruleId: m[1]!, file: rel, line: targetLine, reason });
    }
  }
  return out;
}

export function isInlineIgnored(entries: IgnoreEntry[], finding: Finding): boolean {
  return entries.some(
    (e) =>
      e.ruleId === finding.ruleId &&
      e.file === finding.file &&
      Math.abs(e.line - finding.range.start.line) <= 1,
  );
}

export interface BaselineEntry {
  ruleId: string;
  file: string;
  hash: string;
}

export interface Baseline {
  version: number;
  entries: BaselineEntry[];
}

export const BASELINE_FILE = ".reviewbaseline.json";

export function loadBaseline(root: string): Baseline {
  const p = path.join(root, BASELINE_FILE);
  if (!fs.existsSync(p)) return { version: 1, entries: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Baseline;
    if (parsed && Array.isArray(parsed.entries)) return parsed;
  } catch {
    /* 损坏的 baseline 视为空 */
  }
  return { version: 1, entries: [] };
}

export function saveBaseline(root: string, baseline: Baseline): void {
  fs.writeFileSync(path.join(root, BASELINE_FILE), JSON.stringify(baseline, null, 2) + "\n", "utf8");
}

/** 基线指纹：规则 + 文件 + 归一化代码片段。行号漂移不会让存量问题重新冒出来。 */
export function findingFingerprint(root: string, finding: Finding): string {
  const lines = readSourceLines(root, finding.file);
  const snippet = lines[finding.range.start.line - 1] ?? "";
  const normalized = snippet.trim().replace(/\s+/g, " ");
  return crypto
    .createHash("sha1")
    .update(`${finding.ruleId}|${finding.file}|${normalized}`)
    .digest("hex")
    .slice(0, 16);
}

export function applyBaseline(
  root: string,
  findings: Finding[],
  baseline: Baseline,
): { kept: Finding[]; suppressed: number } {
  const known = new Set(baseline.entries.map((e) => e.hash));
  const kept: Finding[] = [];
  let suppressed = 0;
  for (const f of findings) {
    if (known.has(findingFingerprint(root, f))) {
      suppressed++;
      continue;
    }
    kept.push(f);
  }
  return { kept, suppressed };
}

export function baselineFromFindings(root: string, findings: Finding[]): Baseline {
  const entries: BaselineEntry[] = findings.map((f) => ({
    ruleId: f.ruleId,
    file: f.file,
    hash: findingFingerprint(root, f),
  }));
  return { version: 1, entries };
}
