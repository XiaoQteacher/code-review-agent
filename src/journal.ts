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

export function loadJournal(root: string): Journal {
  const p = journalPath(root);
  if (!fs.existsSync(p)) return { version: 1, snapshots: [], rules: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8")) as Journal;
    if (parsed && Array.isArray(parsed.snapshots)) return parsed;
  } catch {
    /* 损坏时重建 */
  }
  return { version: 1, snapshots: [], rules: {} };
}

export function saveJournal(root: string, journal: Journal): void {
  const p = journalPath(root);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(journal, null, 2) + "\n", "utf8");
}

export function recordScan(root: string, snapshot: ScanSnapshot): void {
  const journal = loadJournal(root);
  journal.snapshots.push(snapshot);
  if (journal.snapshots.length > 200) {
    journal.snapshots = journal.snapshots.slice(-200);
  }
  for (const [ruleId, count] of Object.entries(snapshot.byRule)) {
    const stat = journal.rules[ruleId] ?? { proposed: 0, accepted: 0, rejected: 0 };
    stat.proposed += count;
    journal.rules[ruleId] = stat;
  }
  saveJournal(root, journal);
}

export function recordWeightChange(
  root: string,
  change: { at: string; ruleId: string; from: number; to: number; reason: string },
): void {
  const journal = loadJournal(root);
  if (!journal.weightChanges) journal.weightChanges = [];
  journal.weightChanges.push(change);
  saveJournal(root, journal);
}

export function recordDecision(root: string, ruleId: string, accepted: boolean): void {
  const journal = loadJournal(root);
  const stat = journal.rules[ruleId] ?? { proposed: 0, accepted: 0, rejected: 0 };
  if (accepted) {
    stat.accepted++;
    stat.lastAcceptedAt = new Date().toISOString();
  } else {
    stat.rejected++;
  }
  journal.rules[ruleId] = stat;
  saveJournal(root, journal);
}
