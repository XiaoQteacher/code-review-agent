import fs from "node:fs";
import path from "node:path";

export interface ScanSnapshot {
  at: string;
  revision: string;
  revisionKind: string;
  files: number;
  findings: number;
  byRule: Record<string, number>;
}

export interface RuleStat {
  proposed: number;
  accepted: number;
  rejected: number;
  lastAcceptedAt?: string;
}

export interface Journal {
  version: number;
  snapshots: ScanSnapshot[];
  rules: Record<string, RuleStat>;
  /** v2 权重变更留痕（与 .review/weights.json 双写，便于审计） */
  weightChanges?: Array<{ at: string; ruleId: string; from: number; to: number; reason: string }>;
}

const JOURNAL_DIR = ".review";
const JOURNAL_FILE = "journal.json";

export function journalPath(root: string): string {
  return path.join(root, JOURNAL_DIR, JOURNAL_FILE);
}

function emptyJournal(): Journal {
  return { version: 1, snapshots: [], rules: {} };
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 只读写自有属性，避免 "__proto__" / "constructor" 之类的 ruleId 命中原型链。 */
function ownStat(rules: Record<string, RuleStat>, ruleId: string): RuleStat | undefined {
  if (!ruleId || !Object.prototype.hasOwnProperty.call(rules, ruleId)) return undefined;
  const stat = rules[ruleId];
  return isPlainRecord(stat) ? (stat as unknown as RuleStat) : undefined;
}

/**
 * 按 ruleId 读规则统计的公开入口：只认自有属性。
 * 直接 journal.rules[ruleId] 在 ruleId="__proto__" 时会命中 Object.prototype（读路径的原型污染）。
 */
export function readRuleStat(
  rules: Record<string, RuleStat>,
  ruleId: string,
): RuleStat | undefined {
  return ownStat(rules, ruleId);
}

function setOwnStat(rules: Record<string, RuleStat>, ruleId: string, stat: RuleStat): void {
  Object.defineProperty(rules, ruleId, {
    value: stat,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function loadJournal(root: string): Journal {
  const p = journalPath(root);
  if (!fs.existsSync(p)) return emptyJournal();
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Partial<Journal>;
    if (parsed && Array.isArray(parsed.snapshots)) {
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        snapshots: parsed.snapshots,
        rules: isPlainRecord(parsed.rules) ? (parsed.rules as Record<string, RuleStat>) : {},
        ...(Array.isArray(parsed.weightChanges) ? { weightChanges: parsed.weightChanges } : {}),
      };
    }
  } catch {
    /* 损坏时重建 */
  }
  return emptyJournal();
}

/** 写入 Journal；返回是否成功（只读目录/权限不足时只告警，由调用方决定是否视为失败）。 */
export function saveJournal(root: string, journal: Journal): boolean {
  const p = journalPath(root);
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(journal, null, 2) + "\n", "utf8");
    return true;
  } catch (err) {
    process.stderr.write(`[journal] 写入失败（目标可能只读）：${p} —— ${err instanceof Error ? err.message : String(err)}\n`);
    return false;
  }
}

export function recordScan(root: string, snapshot: ScanSnapshot): boolean {
  const journal = loadJournal(root);
  journal.snapshots.push(snapshot);
  if (journal.snapshots.length > 200) {
    journal.snapshots = journal.snapshots.slice(-200);
  }
  for (const [ruleId, count] of Object.entries(snapshot.byRule)) {
    const prev = ownStat(journal.rules, ruleId);
    const stat: RuleStat = prev
      ? { ...prev, proposed: (prev.proposed ?? 0) + count }
      : { proposed: count, accepted: 0, rejected: 0 };
    setOwnStat(journal.rules, ruleId, stat);
  }
  return saveJournal(root, journal);
}

export function recordWeightChange(
  root: string,
  change: { at: string; ruleId: string; from: number; to: number; reason: string },
): boolean {
  const journal = loadJournal(root);
  if (!journal.weightChanges) journal.weightChanges = [];
  journal.weightChanges.push(change);
  return saveJournal(root, journal);
}

export function recordDecision(root: string, ruleId: string, accepted: boolean): boolean {
  if (!ruleId || ruleId === "__proto__" || ruleId === "constructor" || ruleId === "prototype") {
    process.stderr.write(`[journal] 非法 ruleId：${JSON.stringify(ruleId)}\n`);
    return false;
  }
  const journal = loadJournal(root);
  const prev = ownStat(journal.rules, ruleId);
  const stat: RuleStat = prev
    ? { ...prev, proposed: prev.proposed ?? 0, accepted: prev.accepted ?? 0, rejected: prev.rejected ?? 0 }
    : { proposed: 0, accepted: 0, rejected: 0 };
  if (accepted) {
    stat.accepted++;
    stat.lastAcceptedAt = new Date().toISOString();
  } else {
    stat.rejected++;
  }
  setOwnStat(journal.rules, ruleId, stat);
  return saveJournal(root, journal);
}
