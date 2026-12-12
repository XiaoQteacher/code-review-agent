/** 事实层数据模型。Observer 只产出这些结构化事实，不做任何判断。 */

export interface Position {
  /** 1-based */
  line: number;
  /** 0-based */
  column: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export type Language = "ts" | "tsx" | "js" | "jsx" | "py";

export type SymbolKind =
  | "class"
  | "function"
  | "method"
  | "interface"
  | "type"
  | "variable"
  | "constant"
  | "enum";

export interface FileFact {
  /** 相对项目根的 posix 路径 */
  path: string;
  language: Language;
  hash: string;
  lines: number;
  isTest: boolean;
  dir: string;
  /** 最后一个顶层 import 结束处的字符偏移，用于在 import 之后插入新声明 */
  afterImportsOffset: number;
}

export interface SymbolFact {
  /** 稳定标识：<file>#<name>#<kind> */
  id: string;
  name: string;
  kind: SymbolKind;
  file: string;
  range: Range;
  exported: boolean;
  signature: string;
  complexity: number;
  lines: number;
  params: number;
  /** 引用该符号的位置数量 */
  callSites: number;
  /** 引用分析是否真的跑过（预算耗尽时为 false，callSites 不可信） */
  refsAnalyzed: boolean;
  /** 函数体里包含 JSX —— 视为 React 组件 */
  isComponent: boolean;
  /** 函数体归一化哈希（空白剔除）——用于重复代码检测 */
  bodyHash?: string;
  /** 函数体行数 */
  bodyLines?: number;
}

export interface Reference {
  from: string;
  to: string;
  file: string;
  line: number;
}

export interface ModuleEdge {
  /** 相对路径 */
  from: string;
  to: string;
  specifier: string;
  file: string;
  line: number;
}

export interface ExternalCall {
  /** 调用点文本，如 console.log */
  name: string;
  file: string;
  line: number;
}

export interface LayerDef {
  name: string;
  dir: string;
}

export interface StructureFact {
  dirs: string[];
  layerDefs: LayerDef[];
}

export interface TestIndex {
  implToTest: Record<string, string[]>;
  testFiles: string[];
  /** 有实现但找不到对应测试的文件 */
  uncovered: string[];
}

export type NamingPattern =
  | "camelCase"
  | "PascalCase"
  | "UPPER_SNAKE_CASE"
  | "snake_case"
  | "kebab-case";

export type ConventionClause =
  | { type: "forbid-symbol"; symbol: string }
  | { type: "require-naming"; target: NamingTarget; pattern: NamingPattern }
  | { type: "require-import-prefix"; prefix: string }
  | { type: "forbid-import-prefix"; prefix: string }
  | { type: "require-file-location"; dir: string }
  | { type: "forbid-layer-edge"; upper: string; lower: string };

export type NamingTarget =
  | "function"
  | "variable"
  | "const"
  | "type"
  | "file"
  | "class";

export interface Convention {
  id: string;
  kind: ConventionClause["type"];
  /** 约定出处，文件相对路径 */
  source: string;
  /** 1-based 行号 */
  line: number;
  /** 原文整句 */
  quote: string;
  clause: ConventionClause;
  /** 提取方式：doc = 文档自然语言；config = tsconfig/.reviewrc 结构化配置 */
  origin: "doc" | "config";
}

/** 事实：源码里的数字字面量（已排除 const 声明、枚举成员与 0/1） */
export interface NumericLiteralFact {
  file: string;
  value: string;
  /** 绝对字符偏移 */
  start: number;
  end: number;
  line: number;
  /** 最近的上下文名（属性名 / 变量名 / 参数名），用于推导常量名 */
  contextName?: string;
  /** 所属函数名（顶层为 "<module>"）——用于判断同一数值是否跨函数重复 */
  scope?: string;
  /** 是否出现在条件/比较语境（阈值语义） */
  inCondition?: boolean;
}

/** 事实：`any` 类型注解出现的位置 */
export interface AnyUsageFact {
  file: string;
  line: number;
  /** 最近的命名上下文（变量/参数/属性名） */
  contextName?: string;
}

/** 事实：await 调用点及其是否处于 try 块内 */
export interface AwaitSiteFact {
  file: string;
  line: number;
  insideTry: boolean;
  /** 调用表达式文本 */
  expression: string;
  /** 所属符号 id（没有则为 undefined） */
  enclosingSymbol?: string;
}

export interface LinterFact {
  tool: string;
  enabledRules: string[];
  configPath: string;
}

export interface ProjectFacts {
  root: string;
  /** 评审基准标识 */
  revision: string;
  revisionKind: "git" | "content-hash" | "none";
  files: FileFact[];
  symbols: SymbolFact[];
  references: Reference[];
  modules: ModuleEdge[];
  externalCalls: ExternalCall[];
  numericLiterals: NumericLiteralFact[];
  anyUsages: AnyUsageFact[];
  awaitSites: AwaitSiteFact[];
  structure: StructureFact;
  tests: TestIndex;
  conventions: Convention[];
  linters: LinterFact[];
  /** 被负面清单排除的路径 */
  ignored: string[];
}
