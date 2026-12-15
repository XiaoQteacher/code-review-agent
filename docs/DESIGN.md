# DESIGN

> 本文是实现依据。所有与原始灵感稿冲突之处，以本文 + [ADR](ADR.md) 为准；原始灵感保留在 [灵感存档.md](灵感存档.md)。

---

## 1. 四层职责与边界重划

| 层 | 职责 | 绝不做什么 |
|---|---|---|
| **Observer 感知** | 解析源码与项目配置，产出**纯事实** | 不做判断，不产生发现 |
| **Judge 判断** | 事实 + 规则 + 项目约定 → 发现 | 不改代码 |
| **Rewriter 改写** | 发现 → Patch，由框架统一验证 | 不判定规则、不越权 |
| **Journal 记忆** | 扫描快照 + 采纳信号 → 规则权重 | 不参与判定 |

**为什么重划（原设计的问题）**：原灵感稿让 Observer 直接产出「命名一致性」「跨层调用违规」「死代码」「测试覆盖缺口」，这已经是判断了，代价是发现无法回溯到具体规则、无法回归测试、规则包也无处安放。现改为：

- Observer 只产出事实：符号表、跨文件引用图、类型信息、圈复杂度、函数长度、目录分层、测试文件映射、项目配置与约定文本、外部 lint 结果。
- Judge 负责所有判断：什么算违规、什么算越层、什么算死代码、严重度多少。

结果：每条发现都能回溯到「哪条规则 + 哪份事实 + 哪个证据门槛」，可解释、可回归、可单条测试。

Rewriter 的落盘流程（ADR-023）：**写入 → 命令验证（编译/类型检查/测试）→ 失败即回滚**，任何一项非 pass（含 skipped）都恢复原文件；结构检查（ast-equivalence / api-diff）比较两段文本，在写入前执行。默认不写盘，写入必须走用户显式授权。

---

## 2. 确定性边界（替代「Judge 必须独立进程」）

原方案要求 Judge 跑在独立进程，理由是避免「同一份内存里的自我感觉」。但独立进程只提供**隔离与可复现**，不提供**独立性**——独立性来自基准与测试不可被改。v0 用三点提供确定性，成本低得多：

1. **事实快照冻结**：事实采集一次性完成并冻结为不可变对象，判定阶段只读，规则无法中途改写自己的输入。
2. **规则版本化**：规则包带 version，同一 revision + 同一规则版本 → 同一输出。
3. **验证集中执行**：改写验证只由框架执行（见 §6），规则不参与判定自己成败。

---

## 3. 数据模型

```ts
interface ProjectFacts {
  root: string
  revision: string            // git HEAD —— 评审基准，只读快照
  files: FileFact[]           // 路径、语言、hash、大小
  symbols: SymbolFact[]       // 名称、kind、file、range、签名、类型
  references: Reference[]     // from → to，含是否为动态引用
  metrics: MetricFact[]       // 每个符号的复杂度、长度、参数数、调用点计数
  structure: StructureFact    // 目录分层、命名模式、层级规则
  tests: TestIndex            // 实现文件 → 测试文件映射
  conventions: Convention[]   // 项目显式约定（见 §5）
  linters: LinterResult[]     // ESLint 等外部结果（可选事实源）
}

interface Finding {
  id: string                  // 报告内稳定
  ruleId: string              // 全局稳定 ID，重命名不丢历史
  ruleVersion: string
  category: "correctness" | "performance" | "security" | "maintainability"
  severity: "critical" | "high" | "medium" | "low"
  confidence: number          // 0–1
  file: string
  range: { start: Position; end: Position }
  evidence: Evidence[]        // 见 §4
  impact: string              // 一句话后果，人话
  fixability: "safe" | "review-required" | "manual" | "none"
  patchId?: string            // 框架已生成的候选 diff
  history?: { proposed: number; accepted: number; rejected: number; lastAcceptedAt?: string }
}

interface Evidence {
  kind: "call-path" | "complexity" | "convention-doc" | "cross-reference"
  source: string              // file:line 或 文档路径:行号
  quote: string               // 原文片段
  note: string                // 为什么这构成证据
}

interface Patch {
  id: string
  findingId: string
  diff: string                // unified diff
  touchedFiles: string[]
  requires: VerifyKind[]      // "typecheck" | "test" | "api-diff" | "ast-equivalence"
  risk: "low" | "medium" | "high"
}
```

---

## 4. 发现分类与证据门槛（替代原硬约束）

原约束「每条发现必须能说清会出 bug」与 v0 规则集直接冲突——长函数、重复代码、魔法数字说不出 bug 后果。改为按类别设门槛，**并保留「纯审美一律不报」的原原则**：

| 类别 | 证据门槛 | 典型来源 |
|---|---|---|
| **correctness** | 必须给出**可达路径**：谁调用它、什么输入/状态会触发错误行为 | 跨文件引用图 + 类型信息 |
| **performance** | 必须给出**可量化放大条件**：复杂度、数据规模、调用点数量 | 复杂度指标 + 调用点计数 |
| **security** | 必须给出**具体触发条件**：不可信输入如何到达该点 | 数据流 |
| **maintainability** | 证据不是审美，而是**影响面**：改动此处需连带改几处、调用点多少、是否跨层违规 | 引用图 + 项目结构 |

**执行方式**：候选发现若填不满对应类别的证据栏，直接丢弃，**不进入排序、不占输出名额**。这是抑制噪音最硬的一道闸门。

**约定来源的边界**（验收审计后收窄）：只认「约定写下来的地方」（AGENTS.md / CONTRIBUTING.md / CONVENTIONS.md / docs/conventions/** / docs/architecture/** / .cursor/rules/**），**不认「讨论约定的地方」** —— ADR、ROADMAP、DESIGN、评测报告里的背景描述（如「曾经禁止过 X」）会被误读成现行约定，实测产生过假阳性。

---

## 5. 项目约定来源（差异化核心）

从以下位置提取**项目自己写下来的约定**，作为最高置信度的事实源：

> **提取规则的两条纪律**：
> 1. **分句判极性**：一行文档里常同时出现「必须用 A，不要用 B」两种相反要求，必须按标点切句后逐句判断，禁止对整行取一个极性。
> 2. **只认显式义务**：`tsconfig.paths` 只声明了别名「可用」，不构成「必须使用」的义务，因此从配置推出的导入前缀约定默认不报错。

- `AGENTS.md` / `CLAUDE.md` / `.cursor/rules/**` / `CONTRIBUTING.md`
- 架构文档目录（如 `docs/architecture/**`、`README` 中的架构章节）
- `CODEOWNERS`
- `tsconfig.json` / `jsconfig.json` 的 path 别名与严格度
- `.eslintrc*` / `biome.json` / `prettier` 配置（用于识别已被覆盖的范围，避免重复报告）
- 项目自定义 `.reviewrc`（用户自己写）

由此可派生的发现类型：

1. **违反项目显式约定** — 证据是「文档第 N 行这么写 + 代码第 M 行这么写」，证据链极强、几乎零误报。
2. **跨层调用违规** — 从目录分层与依赖别名推导出的层次规则。
3. **与既有工具重复** — 若 ESLint 某规则已启用，本工具默认不报同类型问题（可在 `.reviewrc` 打开）。

这一类发现是本项目相对通用 lint 工具的核心优势，建议排在 v0 的第一位。

### 5.1 分工原则：谁报 vs 谁改

与 ESLint 的分工**不是「谁报问题」，而是「谁负责改」**：

| | ESLint | 本工具 |
|---|---|---|
| 要不要报 | 由项目配置决定；已启用的规则类型，本工具默认不报 | 独占类：项目约定、跨层调用、重复代码、死导出、缺测试 |
| 怎么改 | 不提供（`--fix` 是文本级） | 每条发现都给 diff，或明确说明为什么不能自动改 |
| 证据形态 | 规则命中 | 证据链 + 可解释排序 + 历史采纳率 |

推论（这条决定了 v0 的能力上限，必须正视）：

- 本工具**独占**的那几条规则（约定违反、跨层、重复、死导出、缺测试），自动修复全都很难——它们都需要语义理解，不是机械变换。
- 因此 v0 的价值是**发现 + 证据**为主，改法为辅；真正的修复能力由 v1 的 **LLM 提案层**承担，且必须过框架统一验证才可写盘。
- 确定性 codemod 只保留给少数机械变换类规则，且仅在 **ESLint 未启用对应规则时接管**——接管就必须给出经过验证的 diff。

---

## 6. 规则接口（修正版）

```ts
interface Rule {
  meta: RuleMeta
  detect(ctx: JudgeContext): RawFinding[]
  fix?(finding: Finding, ctx: JudgeContext): Patch | null
}

interface RuleMeta {
  id: string                 // 稳定 ID，如 "project/convention-violation"
  version: string
  languages: string[]
  category: Finding["category"]
  defaultSeverity: Finding["severity"]
  requires?: VerifyKind[]    // 声明需要哪些验证，由框架执行
  autoFixable: boolean       // true 表示该规则的 diff 可被框架校验等价性
}
```

**关键变更一：`verify` 已从规则接口移除。**
原方案里 `verify(patch): boolean` 由规则自己实现，等于规则自己给自己判卷，与「评分规则不可被被审对象修改」这条不可作弊约束直接冲突。现改为：

- 框架按 `requires` 统一执行验证：typecheck / test / api-diff / ast-equivalence；
- 规则只能产出 diff，**不能宣称自己的 diff 是对的**；
- `autoFixable: true` 的规则，其 diff 必须通过 AST 等价性与 API 签名不变检查，否则框架拒绝写盘；
- **命令验证（typecheck/test）必须在补丁写入后执行**（ADR-023）——写入前跑等于检查旧文件，验证对象错了，整项就是假的。

**关键变更二：规则包形态二选一。**
带 `detect` 函数的规则不是声明式。v0 用**代码包**（TypeScript）；v3 面向社区市场时再引入**数据声明式 DSL**（YAML/JSON Schema），两者不混说。

---

## 7. 影响排序（可解释）

```
score = severityWeight(category, severity)
      × evidenceStrength(evidence)      // 0.5 – 1.5
      × fixabilityFactor(fixability)     // safe 1.2 / review-required 1.0 / manual 0.8 / none 0.7
      × historyFactor(ruleId)            // 采纳率，带先验收缩
```

每条发现必须输出**「为什么是这个分数」的因子明细**，而不是只给一个数字——排序可解释是本项目的核心卖点之一。

**选取顺序**：严格按分数降序截断，**不做任何规则配额重排**。任何把低分发现插到高分前面的规则，都会让「按影响排序」这句话变成谎言。要防单条规则刷屏，靠两件事：规则自己限产（`meta.maxPerInvocation`），以及报告里显示**规则分布**，让「哪条规则在刷屏」成为可见事实，而不是靠偷偷重排掩盖。

**历史必须参与打分**：采纳率在打分阶段就进入分数，而不是事后重算——否则排序与截断都反映不了真实信号。

采纳率用收缩先验，避免冷启动新规则被误杀：

```
p = (accepted + α × 0.5) / (accepted + rejected + α)     // α = 8
historyFactor = 0.7 + 0.6 × p                              // ∈ [0.7, 1.3]
```

---

## 8. 噪音治理三件套

原灵感稿说「一旦开始报噪音，用户第二次就关掉」，但没给机制。v0 必须自带：

1. **baseline 文件**（`.reviewbaseline.json`）：存量发现记入基线，之后只报新增；用 `code-review baseline --update` 刷新。CI 场景的必备件。
2. **inline 抑制**：`// review-ignore: <rule-id> · <理由>`，扫描时跳过并记录理由。
3. **分级策略**：**v0 一律 advisory，永不阻塞 CI**。critical 级阻塞留到 v2 之后作为可选开关。

另有一张**不报清单**（负面清单），重要性不低于正面规则：

生成代码、`vendor/`、`node_modules/`、lock 文件、数据库迁移脚本、测试 fixture 与快照、minified 文件、已被 `eslint-disable` 覆盖的位置、已被 ESLint 规则覆盖的问题类型。

---

## 9. 权限模型与不可作弊区

- 工具**默认只读**。写盘必须由用户显式授权（CLI `--write` / MCP 显式授权参数）。扫描默认不写目标仓库状态，`--journal` 才记录快照；`--update-baseline`、`record_decision` 等显式写操作失败必须可被调用方感知。
- 写盘永远落在**分支**上，不直接改工作区 HEAD。
- **禁改清单**（硬拒绝，Rewriter 层拦截）：测试文件、规则包源码、评分与权重文件、Journal、baseline 文件、项目配置、CI 配置。
- **基准** = 评审开始时的 git HEAD 快照，只读不可改。**环境没有 git 时降级为内容哈希基准**（对全部被扫描文件的 hash 排序后取 SHA-1），并在报告里标明 `revisionKind`，避免假装有版本基准。
- 单次改动上限：单文件 diff 行数上限、单次建议条数上限——这是收敛停止准则在代码层的落点，避免「大扫除」式巨量 diff。

---

## 10. MCP 工具集（修订版）

| 工具 | 作用 | 写盘 | 备注 |
|---|---|---|---|
| `scan_project` | 产出 `report_id` + **分页**发现列表 + 指标快照 | 否 | 支持 severity / path / rule / limit / cursor 筛选 |
| `explain_finding` | 展开证据、失败场景、为什么值得改 | 否 | 传 report_id + finding_id |
| `propose_fix` | 生成 unified diff（不写盘） | 否 | 对 fixability=none 明确返回不可自动修 |
| `apply_fix` | 写入分支并跑统一验证 | **是，需显式授权** | 验证不过则整条丢弃 |
| `verify_fix` | 对比改前改后指标与 API 签名 | 否 | |
| `get_metrics` | 指标趋势（技术债盘点场景） | 否 | 新增 |
| `rule_history` | 某规则的采纳/拒绝统计 | 否 | 原 `evolution_log` 收敛为只查规则 |
| `record_decision` | 采纳/拒绝回流 Journal | 否（写 `.review/journal.json`） | v2 权重演化的信号入口 |

findings 一律用 id 引用；report 有生命周期（默认 24h 或显式释放），避免大仓库一次性返回撑爆上下文。

---

## 11. CLI 形态

```bash
code-review scan ./repo --lang ts --format md --severity high --limit 10
code-review scan ./repo --format json --baseline .reviewbaseline.json
code-review explain <finding-id> --report <report-id>
code-review fix ./repo --rule refactor/magic-number --dry-run
code-review apply <patch-id> --write
code-review baseline ./repo --update
code-review metrics ./repo --trend 30d
```

---

## 11.1 统一验证通道的语义

验证项只有三种结果：`pass` / `fail` / `skipped`。

**`skipped` 不等于通过。** 规则声明需要 `typecheck` 但项目没配命令时，该项记为 skipped，整条补丁的验证结论即为不通过，**拒绝写盘**。理由很直接：没验证过的改法只是「看起来对」，而本项目的全部价值就建立在「可验证」上。

`ast-equivalence` 是**结构等价代理**，不是语义等价证明：它校验导出面、依赖集合、函数集合与函数体语句数不变。它能挡住「提取常量时把导出改掉」「误删函数」这类结构性破坏，但**挡不住函数体内的语义变化**（例如把 `return 1` 改成 `return 2`）。真正的语义安全网是项目的测试套件与类型检查 —— 所以 `requires` 里必须把它们列上。

---

## 12. 数据边界与隐私

默认**本地优先**：事实采集与规则判定全部在本机完成，不出网。

LLM 参与的部分（人话解释、LLM 提案的修复）必须**显式开启**，且配置只来自用户侧环境变量（`CODE_REVIEW_ALLOW_REMOTE` 等），不读被审仓库 `.reviewrc`，并区分：

- 本地模型 / 自托管端点：与本地模式同级，无额外约束。
- 云端模型：开启前明确提示将发送的代码片段范围，默认只发**最小必要片段 + 结构化事实**。

**v0 不依赖 LLM**：无 LLM 时全流程可用，LLM 只是可选增强层。
