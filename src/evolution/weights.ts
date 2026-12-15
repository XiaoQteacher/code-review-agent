import fs from "node:fs";
import path from "node:path";

import type { Journal } from "../journal.js";

/**
 * v2 自进化闭环：基于采纳率自动升降规则权重。
 *
 * 护栏（ROADMAP v2，缺一不可）：
 * 1. 冷启动保护：样本数不足的规则不动（收缩先验兜底，不静默降权）。
 * 2. 单次变动上限 ±20%。
 * 3. 影子运行优先：默认只输出「建议的权重 diff」，--apply --yes 才生效。
 * 4. 变更全部留痕，可回滚。
 * 5. 采纳信号只是加权项之一，不覆盖证据门槛（门槛在 engine，不受权重影响）。
 */

export interface WeightChange {
  at: string;
  ruleId: string;
  from: number;
  to: number;
  reason: string;
}

export interface WeightsFile {
  version: number;
  updatedAt: string;
  weights: Record<string, number>;
  changes: WeightChange[];
}

export const MIN_WEIGHT = 0.5;
export const MAX_WEIGHT = 1.5;
export const MAX_STEP = 0.2;
export const MIN_SAMPLES = 4;
export const PRIOR_ALPHA = 8;

const WEIGHTS_PATH = path.join(".review", "weights.json");

export function loadWeights(root: string): WeightsFile {
  const p = path.join(root, WEIGHTS_PATH);
  if (!fs.existsSync(p)) {
    return { version: 1, updatedAt: "", weights: {}, changes: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<WeightsFile>;
    if (parsed && typeof parsed.weights === "object" && parsed.weights !== null) {
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
        weights: parsed.weights,
        changes: Array.isArray(parsed.changes) ? parsed.changes : [],
      };
    }
  } catch {
    /* 损坏时重建 */
  }
  return { version: 1, updatedAt: "", weights: {}, changes: [] };
}

export function saveWeights(root: string, w: WeightsFile): void {
  const p = path.join(root, WEIGHTS_PATH);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(w, null, 2) + "\n", "utf8");
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

/** 由采纳率推目标权重（收缩先验，与 scoring.historyFactor 同一区间 [0.7, 1.3]）。 */
export function targetWeight(accepted: number, rejected: number): number {
  const p = (accepted + PRIOR_ALPHA * 0.5) / (accepted + rejected + PRIOR_ALPHA);
  return 0.7 + 0.6 * p;
}

export function proposeWeightChanges(journal: Journal, weights: WeightsFile): WeightChange[] {
  const changes: WeightChange[] = [];
  // 同一批变更共用同一个时间戳：rollbackWeights 按 at 识别「最近一批」才完整
  const batchAt = new Date().toISOString();
  for (const [ruleId, stat] of Object.entries(journal.rules)) {
    const samples = stat.accepted + stat.rejected;
    // 冷启动保护：信号不足不动
    if (samples < MIN_SAMPLES) continue;
    const current = weights.weights[ruleId] ?? 1;
    let next = targetWeight(stat.accepted, stat.rejected);
    // 步长上限 ±20%
    const cap = current * MAX_STEP;
    next = clamp(next, current - cap, current + cap);
    next = clamp(next, MIN_WEIGHT, MAX_WEIGHT);
    next = Math.round(next * 1000) / 1000;
    if (Math.abs(next - current) < 0.001) continue;
    changes.push({
      at: batchAt,
      ruleId,
      from: current,
      to: next,
      reason: `采纳 ${stat.accepted} / 拒绝 ${stat.rejected}（目标 ${targetWeight(stat.accepted, stat.rejected).toFixed(3)}，步长上限 ±20%）`,
    });
  }
  return changes;
}

export function applyWeightChanges(root: string, changes: WeightChange[]): WeightsFile {
  const w = loadWeights(root);
  for (const c of changes) {
    w.weights[c.ruleId] = c.to;
    w.changes.push(c);
  }
  w.updatedAt = new Date().toISOString();
  saveWeights(root, w);
  return w;
}

/** 回滚最近一批变更（同一秒内的连续变更视为一批）。 */
export function rollbackWeights(root: string): WeightsFile {
  const w = loadWeights(root);
  if (w.changes.length === 0) return w;
  const lastBatchAt = w.changes[w.changes.length - 1]!.at;
  const batch = w.changes.filter((c) => c.at === lastBatchAt);
  for (const c of batch) {
    w.weights[c.ruleId] = c.from;
  }
  w.changes = w.changes.filter((c) => c.at !== lastBatchAt);
  w.updatedAt = new Date().toISOString();
  saveWeights(root, w);
  return w;
}
