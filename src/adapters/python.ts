import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { pythonBin } from "../util/python.js";

import type {
  AnyUsageFact,
  AwaitSiteFact,
  ExternalCall,
  FileFact,
  ModuleEdge,
  NumericLiteralFact,
  SymbolFact,
} from "../types/facts.js";

/**
 * Python 事实适配器：调用同目录的 py_facts.py（stdlib ast）产出事实，
 * 合并进 ProjectFacts。Python 侧偏移量是「码点」，这里统一转成 UTF-16 索引。
 *
 * 这是原计划 v3 的工作，提前实现以便在真实 Python 仓库上跑验收评测。
 */

export interface PythonFacts {
  files: FileFact[];
  symbols: SymbolFact[];
  modules: ModuleEdge[];
  externalCalls: ExternalCall[];
  numericLiterals: NumericLiteralFact[];
  anyUsages: AnyUsageFact[];
  awaitSites: AwaitSiteFact[];
}

function scriptPath(): string | null {
  const beside = fileURLToPath(new URL("./py_facts.py", import.meta.url));
  if (fs.existsSync(beside)) return beside;
  const srcFallback = fileURLToPath(new URL("../../src/adapters/py_facts.py", import.meta.url));
  return fs.existsSync(srcFallback) ? srcFallback : null;
}

/** 码点偏移 → UTF-16 偏移（emoji 等增补平面字符两者不一致，必须转换） */
function cpToU16(text: string, cpOffsets: number[]): Map<number, number> {
  const need = new Set(cpOffsets);
  const max = cpOffsets.length > 0 ? Math.max(...cpOffsets) : 0;
  const map = new Map<number, number>();
  let cp = 0;
  let u16 = 0;
  while (u16 < text.length && cp <= max) {
    if (need.has(cp)) map.set(cp, u16);
    const code = text.codePointAt(u16)!;
    u16 += code > 0xffff ? 2 : 1;
    cp += 1;
  }
  for (const o of cpOffsets) {
    if (!map.has(o)) map.set(o, text.length);
  }
  return map;
}

interface RawPythonFacts {
  files: Array<{
    path: string;
    language: string;
    hash: string;
    lines: number;
    isTest: boolean;
    dir: string;
    afterImportsOffset: number;
  }>;
  symbols: Array<Record<string, unknown>>;
  modules: Array<{ from: string; to: string; specifier: string; file: string; line: number }>;
  externalCalls: Array<{ name: string; file: string; line: number }>;
  numericLiterals: Array<{
    file: string;
    value: string;
    start: number;
    end: number;
    line: number;
    contextName: string | null;
    scope?: string;
    inCondition?: boolean;
  }>;
  anyUsages: Array<{ file: string; line: number; contextName: string | null }>;
  awaitSites: Array<{
    file: string;
    line: number;
    insideTry: boolean;
    expression: string;
    enclosingSymbol: string | null;
  }>;
}

export function hasPythonFiles(root: string): boolean {
  const check = (dir: string, depth: number): boolean => {
    if (depth > 4) return false;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (["__pycache__", ".git", "node_modules", "venv", ".venv"].includes(e.name)) continue;
        if (check(path.join(dir, e.name), depth + 1)) return true;
      } else if (e.name.endsWith(".py")) {
        return true;
      }
    }
    return false;
  };
  return check(root, 0);
}

let warned = false;
function warnOnce(message: string): void {
  if (warned) return;
  warned = true;
  process.stderr.write(message + "\n");
}

export function observePython(root: string): PythonFacts | null {
  const script = scriptPath();
  if (!script) return null;
  const bin = pythonBin();
  if (!bin) {
    warnOnce("[python-adapter] 未找到可用的 python/python3/py，Python 事实不可用（TS 不受影响）。");
    return null;
  }
  let raw: RawPythonFacts;
  try {
    const out = execFileSync(bin, [script, root], {
      encoding: "utf8",
      timeout: 120 * 1000,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    raw = JSON.parse(out) as RawPythonFacts;
  } catch (err) {
    warnOnce(`[python-adapter] Python 事实采集失败：${err instanceof Error ? err.message : String(err)}`);
    return null;
  }

  const textCache = new Map<string, string>();
  const textOf = (rel: string): string => {
    const hit = textCache.get(rel);
    if (hit !== undefined) return hit;
    let text = "";
    try {
      // 与 Python 侧 utf-8-sig 对齐：偏移体系一律基于无 BOM 文本
      text = fs.readFileSync(path.join(root, rel), "utf8").replace(/^\uFEFF/, "");
    } catch {
      text = "";
    }
    textCache.set(rel, text);
    return text;
  };

  // 偏移转换：按文件收集所需偏移点，一次性换算
  const offsetsByFile = new Map<string, number[]>();
  for (const lit of raw.numericLiterals) {
    const list = offsetsByFile.get(lit.file) ?? [];
    list.push(lit.start, lit.end);
    offsetsByFile.set(lit.file, list);
  }
  for (const f of raw.files) {
    const list = offsetsByFile.get(f.path) ?? [];
    if (f.afterImportsOffset > 0) list.push(f.afterImportsOffset);
    offsetsByFile.set(f.path, list);
  }
  const maps = new Map<string, Map<number, number>>();
  for (const [rel, offsets] of offsetsByFile) {
    maps.set(rel, cpToU16(textOf(rel), offsets));
  }
  const conv = (rel: string, cp: number): number => maps.get(rel)?.get(cp) ?? cp;

  return {
    files: raw.files.map((f) => ({
      path: f.path,
      language: "py",
      hash: f.hash,
      lines: f.lines,
      isTest: f.isTest,
      dir: f.dir,
      afterImportsOffset: conv(f.path, f.afterImportsOffset),
    })),
    symbols: raw.symbols as unknown as SymbolFact[],
    modules: raw.modules,
    externalCalls: raw.externalCalls,
    numericLiterals: raw.numericLiterals.map((l) => ({
      file: l.file,
      value: l.value,
      start: conv(l.file, l.start),
      end: conv(l.file, l.end),
      line: l.line,
      contextName: l.contextName ?? undefined,
      scope: l.scope,
      inCondition: l.inCondition,
    })),
    anyUsages: raw.anyUsages.map((a) => ({
      file: a.file,
      line: a.line,
      contextName: a.contextName ?? undefined,
    })),
    awaitSites: raw.awaitSites.map((a) => ({
      file: a.file,
      line: a.line,
      insideTry: a.insideTry,
      expression: a.expression,
      enclosingSymbol: a.enclosingSymbol ?? undefined,
    })),
  };
}
