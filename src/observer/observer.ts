import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { Node, Project, ScriptTarget, SyntaxKind, VariableDeclarationKind } from "ts-morph";

import type {
  ExternalCall,
  FileFact,
  Language,
  ModuleEdge,
  ProjectFacts,
  Reference,
  StructureFact,
  SymbolFact,
  SymbolKind,
  TestIndex,
} from "../types/facts.js";
import { matchesAny, readEslintFacts, type ReviewConfig } from "../config.js";
import { extractConventions } from "./conventions.js";
import { relPosix, toPosix } from "../util/paths.js";
import { hasPythonFiles, observePython } from "../adapters/python.js";

const SOURCE_EXTENSIONS: Record<string, Language> = {
  ".ts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".jsx": "jsx",
};

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".turbo",
  "vendor",
  ".idea",
  ".vscode",
]);

const GENERATED_MARKER = /@generated|Code generated .*DO NOT EDIT|auto-generated|Auto-generated/i;

function isTestPath(rel: string): boolean {
  return (
    /(^|\/)__tests__\//.test(rel) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) ||
    /(^|\/)tests?\//.test(rel)
  );
}

interface CollectedFile {
  absolute: string;
  rel: string;
  language: Language;
  hash: string;
  lines: number;
}

function collectFiles(root: string, config: ReviewConfig): { kept: CollectedFile[]; ignored: string[] } {
  const kept: CollectedFile[] = [];
  const ignored: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 12) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(full, depth + 1);
        continue;
      }
      const ext = path.extname(entry.name);
      const language = SOURCE_EXTENSIONS[ext];
      if (!language) continue;
      const rel = relPosix(root, full);
      if (matchesAny(rel, config.ignore)) {
        ignored.push(rel);
        continue;
      }
      let text = "";
      try {
        text = fs.readFileSync(full, "utf8");
      } catch {
        continue;
      }
      const head = text.split(/\r?\n/).slice(0, 5).join("\n");
      if (GENERATED_MARKER.test(head)) {
        ignored.push(rel);
        continue;
      }
      kept.push({
        absolute: full,
        rel,
        language,
        hash: crypto.createHash("sha1").update(text).digest("hex").slice(0, 16),
        lines: text.length === 0 ? 0 : text.split(/\r?\n/).length,
      });
    }
  };
  walk(root, 0);
  return { kept, ignored };
}

const lineStartsCache = new Map<string, number[]>();

function columnOf(node: Node, line: number, offset: number): number {
  const sf = node.getSourceFile();
  let starts = lineStartsCache.get(sf.getFilePath());
  if (!starts) {
    starts = [0];
    const text = sf.getFullText();
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\n") starts.push(i + 1);
    }
    lineStartsCache.set(sf.getFilePath(), starts);
  }
  const base = starts[line - 1] ?? 0;
  return Math.max(0, offset - base);
}

function hashBody(node: Node): string {
  // 只取函数体，去掉所有空白后哈希 —— 空白差异不算重复
  const text = node
    .getChildren()
    .filter((c) => c.getKind() === SyntaxKind.Block)
    .map((c) => c.getText().replace(/\s+/g, ""))
    .join("");
  return text.length === 0 ? "" : crypto.createHash("sha1").update(text).digest("hex").slice(0, 16);
}

function bodyLineCount(node: Node): number {
  const block = node.getChildren().find((c) => c.getKind() === SyntaxKind.Block);
  return block ? block.getEndLineNumber() - block.getStartLineNumber() - 1 : 0;
}

/** ts-morph v28：const 判定走 VariableStatement，而非 VariableDeclaration 本身 */
function isConstVar(v: import("ts-morph").VariableDeclaration): boolean {
  const stmt = v.getVariableStatement();
  return stmt !== undefined && stmt.getDeclarationKind() === VariableDeclarationKind.Const;
}

function isFunctionLike(n: Node): boolean {
  return (
    Node.isFunctionDeclaration(n) ||
    Node.isFunctionExpression(n) ||
    Node.isArrowFunction(n) ||
    Node.isMethodDeclaration(n) ||
    Node.isGetAccessorDeclaration(n) ||
    Node.isSetAccessorDeclaration(n)
  );
}

function computeComplexity(fn: Node): number {
  let complexity = 1;
  const visit = (node: Node) => {
    for (const child of node.getChildren()) {
      if (isFunctionLike(child)) continue;
      const kind = child.getKind();
      switch (kind) {
        case SyntaxKind.IfStatement:
        case SyntaxKind.ForStatement:
        case SyntaxKind.ForInStatement:
        case SyntaxKind.ForOfStatement:
        case SyntaxKind.WhileStatement:
        case SyntaxKind.DoStatement:
        case SyntaxKind.CaseClause:
        case SyntaxKind.CatchClause:
        case SyntaxKind.ConditionalExpression:
          complexity++;
          break;
        case SyntaxKind.BinaryExpression: {
          const op = child.asKind(SyntaxKind.BinaryExpression)?.getOperatorToken().getKind();
          if (
            op === SyntaxKind.AmpersandAmpersandToken ||
            op === SyntaxKind.BarBarToken ||
            op === SyntaxKind.QuestionQuestionToken
          ) {
            complexity++;
          }
          break;
        }
        default:
          break;
      }
      visit(child);
    }
  };
  visit(fn);
  return complexity;
}

interface AliasResolver {
  baseUrl: string;
  paths: Record<string, string[]>;
}

function readAliasResolver(root: string): AliasResolver {
  const empty: AliasResolver = { baseUrl: ".", paths: {} };
  const p = path.join(root, "tsconfig.json");
  if (!fs.existsSync(p)) return empty;
  try {
    const raw = fs.readFileSync(p, "utf8");
    const stripped = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const parsed = JSON.parse(stripped);
    const co = parsed?.compilerOptions ?? {};
    return {
      baseUrl: typeof co.baseUrl === "string" ? co.baseUrl : ".",
      paths: typeof co.paths === "object" && co.paths ? co.paths : {},
    };
  } catch {
    return empty;
  }
}

function resolveImport(
  specifier: string,
  fromFile: string,
  root: string,
  alias: AliasResolver,
  known: Set<string>,
): string | undefined {
  const candidates: string[] = [];
  if (specifier.startsWith(".")) {
    const base = path.resolve(path.dirname(fromFile), specifier);
    candidates.push(base);
  } else {
    for (const [pattern, targets] of Object.entries(alias.paths)) {
      if (pattern.endsWith("*")) {
        const prefix = pattern.slice(0, -1);
        if (!specifier.startsWith(prefix)) continue;
        const rest = specifier.slice(prefix.length);
        for (const t of targets) {
          candidates.push(path.resolve(root, alias.baseUrl, t.replace("*", rest)));
        }
      } else if (specifier === pattern) {
        for (const t of targets) candidates.push(path.resolve(root, alias.baseUrl, t));
      }
    }
  }
  const exts = ["", ".ts", ".tsx", ".js", ".jsx", ".d.ts"];
  for (const c of candidates) {
    for (const ext of exts) {
      const full = c + ext;
      if (known.has(full)) return full;
    }
    for (const ext of exts.slice(1)) {
      const full = path.join(c, "index" + ext);
      if (known.has(full)) return full;
    }
  }
  return undefined;
}

function detectRevision(
  root: string,
  files: Array<{ rel: string; hash: string }>,
): { revision: string; kind: "git" | "content-hash" | "none" } {
  try {
    const out = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (out) return { revision: out, kind: "git" };
  } catch {
    /* 没有 git 或不是仓库 */
  }
  if (files.length === 0) return { revision: "empty", kind: "none" };
  const h = crypto
    .createHash("sha1")
    .update(files.map((f) => f.rel + ":" + f.hash).sort().join("\n"))
    .digest("hex")
    .slice(0, 16);
  return { revision: `content:${h}`, kind: "content-hash" };
}

export interface ObserveOptions {
  root: string;
  config: ReviewConfig;
  /** 引用分析的最大符号数，防止大仓库卡死 */
  maxSymbolsForReferences?: number;
}

export function observe(options: ObserveOptions): ProjectFacts {
  const { root, config } = options;
  const maxRefs = options.maxSymbolsForReferences ?? 4000;

  const { kept, ignored } = collectFiles(root, config);
  const known = new Set(kept.map((f) => f.absolute));
  const alias = readAliasResolver(root);

  const tsConfigPath = path.join(root, "tsconfig.json");
  const project = fs.existsSync(tsConfigPath)
    ? new Project({ tsConfigFilePath: tsConfigPath })
    : new Project({ compilerOptions: { target: ScriptTarget.ES2022, allowJs: true } });
  if (!fs.existsSync(tsConfigPath)) project.addSourceFilesAtPaths(kept.map((f) => f.absolute));

  const sourceFiles = project
    .getSourceFiles()
    .filter((sf) => known.has(path.normalize(sf.getFilePath())) || known.has(sf.getFilePath()));

  const sfByAbs = new Map<string, import("ts-morph").SourceFile>();
  for (const sf of sourceFiles) {
    sfByAbs.set(path.normalize(sf.getFilePath()), sf);
    sfByAbs.set(sf.getFilePath(), sf);
  }
  const files: FileFact[] = kept.map((f) => {
    const sf = sfByAbs.get(path.normalize(f.absolute)) ?? sfByAbs.get(f.absolute);
    const imports = sf?.getImportDeclarations() ?? [];
    const lastImport = imports.length > 0 ? imports[imports.length - 1]! : undefined;
    return {
      path: f.rel,
      language: f.language,
      hash: f.hash,
      lines: f.lines,
      isTest: isTestPath(f.rel),
      dir: f.rel.includes("/") ? f.rel.slice(0, f.rel.lastIndexOf("/")) : "",
      afterImportsOffset: lastImport ? lastImport.getEnd() : 0,
    };
  });

  const symbols: SymbolFact[] = [];
  const references: Reference[] = [];
  const modules: ModuleEdge[] = [];
  const externalCalls: ExternalCall[] = [];
  const numericLiterals: import("../types/facts.js").NumericLiteralFact[] = [];
  const anyUsages: import("../types/facts.js").AnyUsageFact[] = [];
  const awaitSites: import("../types/facts.js").AwaitSiteFact[] = [];
  const symbolIdsByFile = new Map<string, string[]>();

  const pushSymbol = (
    node: Node,
    kind: SymbolKind,
    file: string,
    name: string,
    exported: boolean,
    signature: string,
  ) => {
    const start = node.getStart();
    const end = node.getEnd();
    const startLine = node.getStartLineNumber();
    const endLine = node.getEndLineNumber();
    const id = `${file}#${name}#${kind}`;
    const fact: SymbolFact = {
      id,
      name,
      kind,
      file,
      range: {
        start: { line: startLine, column: columnOf(node, startLine, node.getStart()) },
        end: { line: endLine, column: columnOf(node, endLine, node.getEnd()) },
      },
      exported,
      signature,
      complexity: isFunctionLike(node) ? computeComplexity(node) : 0,
      bodyHash: isFunctionLike(node) ? hashBody(node) : undefined,
      bodyLines: isFunctionLike(node) ? bodyLineCount(node) : undefined,
      refsAnalyzed: false,
      isComponent:
        kind === "function" &&
        node.getDescendants().some((d) => d.getKind() === SyntaxKind.JsxElement),
      lines: endLine - startLine + 1,
      params: (
        Node.isFunctionDeclaration(node) ||
        Node.isMethodDeclaration(node) ||
        Node.isArrowFunction(node)
      )
        ? node.getParameters().length
        : 0,
      callSites: 0,
    };
    void start;
    void end;
    symbols.push(fact);
    const list = symbolIdsByFile.get(file);
    if (list) list.push(id);
    else symbolIdsByFile.set(file, [id]);
    return fact;
  };

  for (const sf of sourceFiles) {
    const file = relPosix(root, sf.getFilePath());
    for (const cls of sf.getClasses()) {
      const nameNode = cls.getNameNode();
      pushSymbol(
        cls,
        "class",
        file,
        cls.getName() ?? "",
        cls.isExported(),
        cls.getText().split("{")[0]!.trim().replace(/\s+/g, " "),
      );
      for (const m of cls.getMethods()) {
        pushSymbol(
          m,
          "method",
          file,
          `${cls.getName()}.${m.getName()}`,
          cls.isExported(),
          m.getText().split("{")[0]!.trim().replace(/\s+/g, " "),
        );
      }
      void nameNode;
    }
    for (const fn of sf.getFunctions()) {
      pushSymbol(
        fn,
        "function",
        file,
        fn.getName() ?? "<anonymous>",
        fn.isExported(),
        fn.getText().split("{")[0]!.trim().replace(/\s+/g, " "),
      );
    }
    for (const itf of sf.getInterfaces()) {
      pushSymbol(
        itf,
        "interface",
        file,
        itf.getName(),
        itf.isExported(),
        itf.getText().split("{")[0]!.trim().replace(/\s+/g, " "),
      );
    }
    for (const ta of sf.getTypeAliases()) {
      pushSymbol(
        ta,
        "type",
        file,
        ta.getName(),
        ta.isExported(),
        ta.getText().split("=")[0]!.trim().replace(/\s+/g, " "),
      );
    }
    for (const en of sf.getEnums()) {
      pushSymbol(
        en,
        "enum",
        file,
        en.getName(),
        en.isExported(),
        `enum ${en.getName()}`,
      );
    }
    for (const v of sf.getVariableDeclarations()) {
      // 顶层变量声明的父节点是 VariableStatement（再往上是 SourceFile）
      const stmt = v.getVariableStatement();
      if (!stmt || !Node.isSourceFile(stmt.getParent())) continue;
      const kind: SymbolKind = isConstVar(v) ? "constant" : "variable";
      pushSymbol(
        v,
        kind,
        file,
        v.getName(),
        v.isExported(),
        v.getTypeNode()?.getText() ?? v.getType().getText(),
      );
    }

    // 模块依赖边
    const specifiers: Array<{ spec: string; line: number }> = [];
    for (const imp of sf.getImportDeclarations()) {
      specifiers.push({ spec: imp.getModuleSpecifierValue(), line: imp.getStartLineNumber() });
    }
    for (const exp of sf.getExportDeclarations()) {
      const spec = exp.getModuleSpecifierValue();
      if (spec) specifiers.push({ spec, line: exp.getStartLineNumber() });
    }
    for (const s of specifiers) {
      const target = resolveImport(s.spec, sf.getFilePath(), root, alias, known);
      modules.push({
        from: file,
        to: target ? relPosix(root, target) : s.spec,
        specifier: s.spec,
        file,
        line: s.line,
      });
    }

    // 外部调用（解析不到项目内定义的调用）
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const expr = call.getExpression();
      let name: string;
      if (Node.isIdentifier(expr)) name = expr.getText();
      else if (Node.isPropertyAccessExpression(expr)) name = expr.getText();
      else continue;
      const defs = expr.getSymbol()?.getDeclarations() ?? [];
      const isLocal = defs.some((d) => {
        const p = path.normalize(d.getSourceFile().getFilePath());
        return known.has(p) || known.has(d.getSourceFile().getFilePath());
      });
      if (isLocal) continue;
      externalCalls.push({
        name,
        file,
        line: call.getStartLineNumber(),
      });
    }

    // 数字字面量（事实层，不做判断）
    if (!isTestPath(file)) {
      for (const lit of sf.getDescendantsOfKind(SyntaxKind.NumericLiteral)) {
        const parent = lit.getParent();
        if (parent && Node.isVariableDeclaration(parent) && isConstVar(parent)) {
          continue;
        }
        if (parent && Node.isEnumMember(parent)) continue;
        const raw = lit.getLiteralText();
        if (raw === "0" || raw === "1") continue;
        let inEnum = false;
        let ctx: string | undefined;
        let cur: Node | undefined = lit.getParent();
        while (cur) {
          if (Node.isEnumMember(cur) || Node.isEnumDeclaration(cur)) {
            inEnum = true;
            break;
          }
          if (!ctx) {
            if (Node.isPropertyAssignment(cur)) ctx = cur.getName();
            else if (Node.isVariableDeclaration(cur)) ctx = cur.getName();
            else if (Node.isParameterDeclaration(cur)) ctx = cur.getName();
            else if (Node.isCallExpression(cur)) ctx = cur.getExpression().getText();
          }
          cur = cur.getParent();
        }
        if (inEnum) continue;
        // 已经有名字的数值不报：对象属性、参数默认值、属性声明
        const immediate = lit.getParent();
        if (
          immediate &&
          (Node.isPropertyAssignment(immediate) ||
            Node.isParameterDeclaration(immediate) ||
            Node.isPropertySignature(immediate) ||
            Node.isPropertyDeclaration(immediate))
        ) {
          continue;
        }
        // scope：最近的函数；inCondition：是否处于条件/比较语境
        let scopeName = "<module>";
        let inCondition = false;
        let walk: Node | undefined = lit.getParent();
        while (walk) {
          if (
            Node.isFunctionDeclaration(walk) ||
            Node.isMethodDeclaration(walk) ||
            Node.isFunctionExpression(walk)
          ) {
            if (scopeName === "<module>") scopeName = walk.getName() ?? "<anonymous>";
          }
          // 只有字面量真的落在「条件表达式」里才算阈值；
          // if 体内的时间常量不是阈值（否则 if (ok) { setTimeout(f, 4000) } 会误报）
          if (
            Node.isIfStatement(walk) ||
            Node.isWhileStatement(walk) ||
            Node.isDoStatement(walk)
          ) {
            const cond = walk.getExpression();
            if (lit.getStart() >= cond.getStart() && lit.getEnd() <= cond.getEnd()) {
              inCondition = true;
            }
          } else if (Node.isConditionalExpression(walk)) {
            const cond = walk.getCondition();
            if (lit.getStart() >= cond.getStart() && lit.getEnd() <= cond.getEnd()) {
              inCondition = true;
            }
          } else if (Node.isForStatement(walk)) {
            const cond = walk.getCondition();
            if (cond && lit.getStart() >= cond.getStart() && lit.getEnd() <= cond.getEnd()) {
              inCondition = true;
            }
          }
          if (Node.isBinaryExpression(walk)) {
            const op = walk.getOperatorToken().getKind();
            if (
              [
                SyntaxKind.LessThanToken,
                SyntaxKind.LessThanEqualsToken,
                SyntaxKind.GreaterThanToken,
                SyntaxKind.GreaterThanEqualsToken,
                SyntaxKind.EqualsEqualsToken,
                SyntaxKind.EqualsEqualsEqualsToken,
                SyntaxKind.ExclamationEqualsToken,
                SyntaxKind.ExclamationEqualsEqualsToken,
              ].includes(op)
            ) {
              inCondition = true;
            }
          }
          walk = walk.getParent();
        }
        numericLiterals.push({
          file,
          value: raw,
          start: lit.getStart(),
          end: lit.getEnd(),
          line: lit.getStartLineNumber(),
          contextName: ctx,
          scope: scopeName,
          inCondition,
        });
      }

      // any 类型注解
      for (const anyNode of sf.getDescendantsOfKind(SyntaxKind.AnyKeyword)) {
        let ctxName: string | undefined;
        let cur: Node | undefined = anyNode.getParent();
        while (cur) {
          if (Node.isVariableDeclaration(cur)) {
            ctxName = cur.getName();
            break;
          }
          if (Node.isParameterDeclaration(cur)) {
            ctxName = cur.getName();
            break;
          }
          if (Node.isPropertySignature(cur)) {
            ctxName = cur.getName();
            break;
          }
          cur = cur.getParent();
        }
        anyUsages.push({ file, line: anyNode.getStartLineNumber(), contextName: ctxName });
      }

      // await 调用点：是否被 try 包裹
      for (const awaitExpr of sf.getDescendantsOfKind(SyntaxKind.AwaitExpression)) {
        let insideTry = false;
        let enclosing: string | undefined;
        let cur: Node | undefined = awaitExpr.getParent();
        while (cur) {
          if (Node.isTryStatement(cur)) {
            insideTry = true;
          }
          if (isFunctionLike(cur) && !enclosing) {
            const fname =
              (Node.isFunctionDeclaration(cur) || Node.isMethodDeclaration(cur)) && cur.getName()
                ? cur.getName()
                : "<anonymous>";
            enclosing = `${file}#${fname}#function`;
          }
          cur = cur.getParent();
        }
        const inner = awaitExpr.getExpression();
        awaitSites.push({
          file,
          line: awaitExpr.getStartLineNumber(),
          insideTry,
          expression: inner.getText(),
          enclosingSymbol: enclosing,
        });
      }
    }
  }

  // 引用图（语言服务），仅对前 maxRefs 个符号查询
  const ls = project.getLanguageService();
  const byId = new Map(symbols.map((s) => [s.id, s]));
  let refBudget = maxRefs;
  for (const sf of sourceFiles) {
    const file = relPosix(root, sf.getFilePath());
    const ids = symbolIdsByFile.get(file) ?? [];
    for (const id of ids) {
      if (refBudget <= 0) break;
      const fact = byId.get(id);
      if (!fact) continue;
      const node = findNameNode(sf, fact.name, fact.kind);
      if (!node) continue;
      try {
        const found = ls.findReferences(node) ?? [];
        let count = 0;
        for (const rs of found) {
          for (const ref of rs.getReferences()) {
            count++;
            references.push({
              from: id,
              to: id,
              file: relPosix(root, ref.getSourceFile().getFilePath()),
              line: ref.getNode().getStartLineNumber(),
            });
          }
        }
        fact.callSites = Math.max(0, count - 1);
        fact.refsAnalyzed = true;
      } catch {
        /* 语言服务偶尔在畸形文件上失败，跳过即可 */
      }
      refBudget--;
    }
  }

  // Python 项目：调用 stdlib ast 采集器，事实合并进同一份 ProjectFacts
  if (hasPythonFiles(root)) {
    const py = observePython(root);
    if (py) {
      const seenFiles = new Set(files.map((f) => f.path));
      for (const f of py.files) {
        if (!seenFiles.has(f.path)) {
          seenFiles.add(f.path);
          files.push(f);
        }
      }
      symbols.push(...py.symbols);
      modules.push(...py.modules);
      externalCalls.push(...py.externalCalls);
      numericLiterals.push(...py.numericLiterals);
      anyUsages.push(...py.anyUsages);
      awaitSites.push(...py.awaitSites);
    }
  }

  // 结构与分层
  const dirs = [...new Set(files.map((f) => f.dir).filter(Boolean))].sort();
  const structure: StructureFact = { dirs, layerDefs: config.layers };

  // 测试索引
  const fileSet = new Set(files.map((f) => f.path));
  const implToTest: Record<string, string[]> = {};
  const testFiles: string[] = [];
  for (const f of files) {
    if (f.isTest) testFiles.push(f.path);
  }
  const uncovered: string[] = [];
  const bareName = (p: string): string => {
    const base = p.replace(/\.[^.]+$/, "");
    return base.includes("/") ? base.slice(base.lastIndexOf("/") + 1) : base;
  };
  for (const f of files) {
    if (f.isTest) continue;
    const base = f.path.replace(/\.[^.]+$/, "");
    const dir = f.dir;
    const bare = bareName(f.path);
    const candidates =
      f.path.endsWith(".py")
        ? [
            `tests/test_${bare}.py`,
            `tests/${bare}_test.py`,
            `${dir}/test_${bare}.py`,
            `${dir}/__tests__/test_${bare}.py`,
            `${dir}/${bare}_test.py`,
          ]
        : [
            `${base}.test.ts`,
            `${base}.test.tsx`,
            `${base}.spec.ts`,
            `${base}.spec.tsx`,
            `${dir}/__tests__/${bare}.ts`,
            `${dir}/__tests__/${bare}.tsx`,
          ];
    const found = candidates.filter((c) => fileSet.has(c));
    if (found.length === 0) uncovered.push(f.path);
    else implToTest[f.path] = found;
  }
  const tests: TestIndex = { implToTest, testFiles, uncovered };

  const { revision, kind } = detectRevision(
    root,
    files.map((f) => ({ rel: f.path, hash: f.hash })),
  );

  return {
    root,
    revision,
    revisionKind: kind,
    files,
    symbols,
    references,
    modules,
    externalCalls,
    numericLiterals,
    anyUsages,
    awaitSites,
    structure,
    tests,
    conventions: extractConventions(root),
    linters: readEslintFacts(root),
    ignored,
  };
}

function findNameNode(sf: import("ts-morph").SourceFile, name: string, kind: SymbolKind): Node | undefined {
  const short = name.includes(".") ? name.split(".").pop()! : name;
  const container = {
    class: () => sf.getClasses(),
    function: () => sf.getFunctions(),
    method: () => sf.getClasses().flatMap((c) => c.getMethods()),
    interface: () => sf.getInterfaces(),
    type: () => sf.getTypeAliases(),
    enum: () => sf.getEnums(),
    variable: () => sf.getVariableDeclarations().filter((v) => !isConstVar(v)),
    constant: () => sf.getVariableDeclarations().filter((v) => isConstVar(v)),
  }[kind]();
  return container.find((n) => n.getName() === short);
}
