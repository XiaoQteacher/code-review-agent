import { Project, ScriptTarget, Node } from "ts-morph";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { VerifyKind } from "../types/rules.js";

/**
 * 统一验证通道（ADR-003 / ADR-019）。
 *
 * 两组检查，语义不同：
 * - **结构检查**（ast-equivalence / api-diff）：比较 before/after 两段文本，
 *   不依赖磁盘，任何时机都真实有效。
 * - **命令检查**（typecheck / test）：跑真实命令，看到的是**磁盘上的代码**。
 *   所以它必须在补丁写入之后执行 —— 在写入前跑等于检查旧文件（实测踩过：
 *   完全损坏的补丁也能「typecheck 通过」）。流程见 rewrite/apply.ts：
 *   写入 → 命令验证 → 失败即回滚。
 */

export type VerifyStatus = "pass" | "fail" | "skipped";

export interface VerifyResult {
  kind: VerifyKind;
  status: VerifyStatus;
  detail: string;
}

export interface VerifyReport {
  /** 只有全部验证项都是 pass 才为 true；skipped 不算通过 */
  ok: boolean;
  results: VerifyResult[];
}

function parse(text: string, fileName: string) {
  const project = new Project({ compilerOptions: { target: ScriptTarget.ES2022, allowJs: true } });
  return project.createSourceFile(fileName, text, { overwrite: true });
}

interface Surface {
  exports: string[];
  imports: string[];
  functions: string[];
  bodyStatements: Record<string, number>;
}

const PY_SURFACE_SCRIPT = fileURLToPath(new URL("../adapters/py_surface.py", import.meta.url));

interface PySurface {
  exports: string[];
  functions: string[];
  imports: string[];
  bodyStatements: Record<string, number>;
}

/** Python 的表面结构：调 stdlib ast 脚本，而不是让 ts-morph 去啃 Python。 */
function pySurfaceOf(text: string): PySurface | null {
  try {
    const out = execFileSync("python", [PY_SURFACE_SCRIPT], {
      input: text,
      encoding: "utf8",
      timeout: 60 * 1000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    return JSON.parse(out) as PySurface;
  } catch {
    return null;
  }
}

function surfaceOf(text: string, fileName: string): Surface {
  if (fileName.endsWith(".py")) {
    const py = pySurfaceOf(text);
    return {
      exports: py?.exports ?? [],
      imports: py?.imports ?? [],
      functions: py?.functions ?? [],
      bodyStatements: py?.bodyStatements ?? {},
    };
  }
  const sf = parse(text, fileName);
  const exports: string[] = [];
  const imports: string[] = [];
  const functions: string[] = [];
  const bodyStatements: Record<string, number> = {};

  for (const imp of sf.getImportDeclarations()) {
    imports.push(imp.getModuleSpecifierValue() ?? "");
  }
  for (const cls of sf.getClasses()) {
    exports.push(`class ${cls.getName()}`);
    for (const m of cls.getMethods()) {
      const key = `${cls.getName() ?? ""}.${m.getName()}`;
      functions.push(key);
      bodyStatements[key] = m.getStatements().length;
    }
  }
  for (const fn of sf.getFunctions()) {
    const fnName = fn.getName() ?? "<anonymous>";
    exports.push(`function ${fnName}`);
    functions.push(fnName);
    bodyStatements[fnName] = fn.getStatements().length;
  }
  for (const itf of sf.getInterfaces()) exports.push(`interface ${itf.getName()}`);
  for (const ta of sf.getTypeAliases()) exports.push(`type ${ta.getName()}`);
  for (const en of sf.getEnums()) exports.push(`enum ${en.getName()}`);
  for (const v of sf.getVariableDeclarations()) {
    const stmt = v.getVariableStatement();
    if (!stmt || !Node.isSourceFile(stmt.getParent())) continue;
    if (v.isExported()) exports.push(`const ${v.getName()}`);
  }

  return {
    exports: exports.sort(),
    imports: imports.sort(),
    functions: functions.sort(),
    bodyStatements,
  };
}

function diffArrays(a: string[], b: string[]): string[] {
  const setB = new Set(b);
  const setA = new Set(a);
  const removed = a.filter((x) => !setB.has(x));
  const added = b.filter((x) => !setA.has(x));
  return [...removed.map((x) => `- ${x}`), ...added.map((x) => `+ ${x}`)];
}

export function verifyAstEquivalence(
  file: string,
  before: string,
  after: string,
): VerifyResult {
  const a = surfaceOf(before, file);
  const b = surfaceOf(after, file);
  const problems: string[] = [];
  const exportDiff = diffArrays(a.exports, b.exports);
  if (exportDiff.length > 0) problems.push(`导出面变化：${exportDiff.join("，")}`);
  const importDiff = diffArrays(a.imports, b.imports);
  if (importDiff.length > 0) problems.push(`依赖变化：${importDiff.join("，")}`);
  const fnDiff = diffArrays(a.functions, b.functions);
  if (fnDiff.length > 0) problems.push(`函数集合变化：${fnDiff.join("，")}`);
  for (const key of Object.keys(a.bodyStatements)) {
    if (a.bodyStatements[key] !== b.bodyStatements[key]) {
      problems.push(`函数 ${key} 的语句数从 ${a.bodyStatements[key]} 变为 ${b.bodyStatements[key]}`);
    }
  }
  if (problems.length > 0) {
    return { kind: "ast-equivalence", status: "fail", detail: problems.join("；") };
  }
  return { kind: "ast-equivalence", status: "pass", detail: "导出面、依赖与函数结构保持一致" };
}

export function verifyApiDiff(
  file: string,
  before: string,
  after: string,
): VerifyResult {
  const a = surfaceOf(before, file);
  const b = surfaceOf(after, file);
  const diff = diffArrays(a.exports, b.exports);
  if (diff.length > 0) {
    return { kind: "api-diff", status: "fail", detail: `公开 API 变化：${diff.join("，")}` };
  }
  return { kind: "api-diff", status: "pass", detail: "公开 API 未变化" };
}

export function runCommand(
  root: string,
  cmd: string,
): { status: VerifyStatus; detail: string } {
  try {
    const shell = process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "/bin/sh";
    execFileSync(shell, process.platform === "win32" ? ["/c", cmd] : ["-c", cmd], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      timeout: 10 * 60 * 1000,
    });
    return { status: "pass", detail: `命令成功：${cmd}` };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const detail = (e.stderr || e.stdout || e.message || "命令失败").toString().trim().slice(0, 800);
    return { status: "fail", detail: `命令失败：${cmd}\n${detail}` };
  }
}

export interface VerifyInput {
  file: string;
  before: string;
  after: string;
}

/** 结构检查：纯文本比较，与磁盘无关。 */
export function structuralChecks(inputs: VerifyInput[], requires: VerifyKind[]): VerifyReport {
  const results: VerifyResult[] = [];
  if (requires.includes("ast-equivalence") || requires.includes("api-diff")) {
    for (const input of inputs) {
      if (requires.includes("ast-equivalence")) {
        results.push(verifyAstEquivalence(input.file, input.before, input.after));
      }
      if (requires.includes("api-diff")) {
        results.push(verifyApiDiff(input.file, input.before, input.after));
      }
    }
  }
  return { ok: results.every((r) => r.status === "pass"), results };
}

/**
 * 命令检查：在**当前磁盘状态**上跑 typecheck / test。
 * 调用方必须保证补丁已经写入（applyWithVerification 的流程），否则验的是旧代码。
 */
export function commandChecks(
  root: string,
  requires: VerifyKind[],
  verifyCommands: { typecheck?: string; test?: string },
): VerifyReport {
  const results: VerifyResult[] = [];
  if (requires.includes("typecheck")) {
    if (verifyCommands.typecheck) {
      const r = runCommand(root, verifyCommands.typecheck);
      results.push({ kind: "typecheck", status: r.status, detail: r.detail });
    } else {
      results.push({
        kind: "typecheck",
        status: "skipped",
        detail: "未配置 typecheck 命令（.reviewrc 的 verify.typecheck）",
      });
    }
  }
  if (requires.includes("test")) {
    if (verifyCommands.test) {
      const r = runCommand(root, verifyCommands.test);
      results.push({ kind: "test", status: r.status, detail: r.detail });
    } else {
      results.push({
        kind: "test",
        status: "skipped",
        detail: "未配置 test 命令（.reviewrc 的 verify.test）",
      });
    }
  }
  return { ok: results.length > 0 && results.every((r) => r.status === "pass"), results };
}
