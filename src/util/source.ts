import fs from "node:fs";
import path from "node:path";

/**
 * 源码行缓存。
 * 必须按 mtime 失效：长驻进程（MCP server）里文件会被改，
 * 若缓存不失效，规则会拿到过期证据 —— 那是比误报更糟的失败。
 */
interface CacheEntry {
  mtimeMs: number;
  size: number;
  lines: string[];
}

const cache = new Map<string, CacheEntry>();

export function readSourceLines(root: string, rel: string): string[] {
  const key = path.join(root, rel);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(key);
  } catch {
    cache.delete(key);
    return [];
  }
  const hit = cache.get(key);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    return hit.lines;
  }
  let lines: string[] = [];
  try {
    // 剥 BOM：与改写通道的偏移体系一致
    lines = fs.readFileSync(key, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  } catch {
    lines = [];
  }
  cache.set(key, { mtimeMs: stat.mtimeMs, size: stat.size, lines });
  return lines;
}

export function readSourceLine(root: string, rel: string, line: number): string {
  const lines = readSourceLines(root, rel);
  return (lines[line - 1] ?? "").trim();
}
