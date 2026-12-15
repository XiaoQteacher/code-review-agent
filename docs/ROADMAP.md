# ROADMAP

## 项目状态词汇表（全文统一使用）

| 状态 | 定义 |
|---|---|
| Implemented | 功能代码已实现 |
| Unit-tested | 单元/MCP 测试通过 |
| Evaluated (fixture) | 在本仓库合成 fixture 上完成评测 |
| Evaluated (real repo) | 在真实仓库上完成评测 |
| Independently verified | 经独立人员/独立流程复核 |
| Production-ready | 达到正式使用验收标准 |

当前总状态：**Implemented + Unit-tested + Evaluated (fixture)**；
**Evaluated (real repo)** 与 **Independently verified** 为 **Pending**。

---

## v0 — 事实采集 + 规则引擎 + 诚实边界

### 范围

- TypeScript 单语言，ts-morph 解析。
- **CLI 优先**，MCP server 后置（v0.5）。规则调试阶段需要直接看中间结果，反过来先做 MCP 会来回绕。
- Observer：符号表、跨文件引用图、类型信息、复杂度、目录分层、测试索引、**项目约定提取**、ESLint 配置与结果接入。
- Judge：规则引擎 + 分类证据门槛 + 可解释排序 + 上限截断。
- Rewriter：只做少数确定性最强的自动修复，默认不写盘。
- Journal：只落扫描快照与基础统计，权重学习在 v2。

### 规则分级（已与 ESLint 对账）

定位是「样式交给 ESLint」，所以每条规则都必须先回答：**ESLint 能不能做？**

| 规则 ID | ESLint 能否覆盖 | 检测 | 自动修复 | 说明 |
|---|---|:--:|:--:|---|
| `project/convention-violation` | **不能**（需读文档） | ✓ | ✗ | 违反项目显式约定，证据链最强，v0 头号目标 |
| `structure/layer-violation` | **不能**（需跨文件依赖图） | ✓ | ✗ | 跨层调用 |
| `refactor/duplicate-code` | 基本不能 | ✓ | ✗ | 跨文件提取，误伤风险高 |
| `refactor/dead-export` | 不能（knip 之类是独立工具） | ✓ | ✗ | 动态引用 / barrel / 模板字符串误判率高 |
| `quality/missing-test` | 不能 | ✓ | ✗ | 生成测试属 LLM 阶段 |
| `refactor/deep-nesting` | 能（`max-depth`） | ✗ | ✗ | **未实现**（撤出 v0：与 long-function 阈值重叠，且无独立证据价值） |
| `refactor/magic-number` | 能（`no-magic-numbers`） | ✓ | ✓ | 同上，接管即给 diff |
| `hygiene/import-consistency` | 能（`import/*`） | ✗ | ✗ | **未实现**（撤出 v0：import 整理是 formatter 的职责） |
| `refactor/long-function` | 能（`complexity`） | ✓ | ✗ | 默认交给 ESLint |
| `type/any-abuse` | 能（`no-explicit-any`） | ✓ | ✗ | 默认交给 ESLint |
| `correctness/missing-error-handling` | 部分（需 type-aware linting） | ✓ | ✗ | ESLint 未启用 type-aware 规则时接管检测；**永远不自动补 catch** |

**这张表的两个结论（都要诚实面对）**：

1. **本工具独占的 5 条规则，自动修复全都很难**——它们都需要语义理解（读约定、判断真重复、确认无动态引用）。这是「样式交给 ESLint」的直接代价，必须承认。
2. 因此 v0 的价值定位是**「发现 + 证据」为主**，「改法」为辅；真正的修复能力要靠 v0.5/v1 的 **LLM 提案层**（由框架统一验证兜底），而不是靠确定性 codemod。

> 这也是为什么 ADR-001 说分工是「**谁报 vs 谁改**」：ESLint 决定「要不要报」，本工具对每一条它报出的发现负责——要么给出经过验证的 diff，要么明确说明为什么不能自动改（`fixability` 字段）。

### 交付物

CLI 可跑；Markdown 与 JSON 报告；候选 diff；baseline 与 inline 抑制；离线评测脚本（已实现，见下方 v0 实现状态）。

### 验收标准（全部满足才算 v0 完成）

1. 在 **2 个人工审阅过的真实仓库**上，规则级 precision ≥ 0.8。
2. 每条发现都能给出 `file:line` + 一个具体后果，且能回溯到规则与事实。
3. 自动修复 100% 通过 typecheck + test + API 签名不变检查，且未经授权绝不写盘。
4. 中型仓库（5k–20k 行 TS）端到端 ≤ 5 分钟。
5. 单次输出 ≤ 10 条，**严格全局按可解释分数降序**（不做规则配额重排）；单条规则的刷屏风险由规则自限产量与报告中的规则分布控制。
6. 同一输入两次运行输出完全一致（除时间戳）。
7. **对照组检验**：在同一批仓库上与 ESLint 并行跑，
   - 本工具报告的发现中，ESLint 也能覆盖的比例 **< 20%**（证明差异化真实存在）；
   - 本工具的 precision 相对 ESLint 基线**不下降**（证明不是靠噪音换覆盖面）；
   - 人工盲审确认的**独有增量发现数 > 0**（证明跨文件/项目约定这条线走得通）。

> 对照组不是可选炫技点，而是 v0 的验收条件之一。
> 没有对照组，这个项目就只是自我感觉良好。

### v0 实现状态（2026-12-12）

已落地：

- **Observer**：符号表、跨文件引用图（语言服务）、模块依赖边（含 tsconfig 别名解析）、外部调用、数字字面量、目录结构、测试索引、约定提取、ESLint 配置读取、内容哈希/git 双基准。
- **Judge**：规则引擎 + 四类证据门槛 + 可解释打分（采纳率在打分阶段即生效，先于排序与截断）+ 严格全局分数降序 + 规则自限产量 + 同证据去重。
- **规则 3 条**：`project/convention-violation`（6 类约定子句）、`structure/layer-violation`（文档推导 + .reviewrc 配置）、`refactor/magic-number`（ESLint 未启用时接管）。
- **噪音治理三件套**：baseline 增量抑制、行内 `review-ignore` 抑制、advisory 不阻塞（已实测：首轮 9 条 → 次轮 0 条；行内抑制命中 1 条）。
- **Rewriter**：唯一一条确定性改法 `refactor/magic-number`（提取常量），AST 级编辑 + 行级 LCS unified diff。
- **统一验证通道**：`ast-equivalence` / `api-diff` / `typecheck` / `test` 由框架执行，规则不参与判定；skipped 不算通过。**支持 Python**（`py_surface.py` 表面比对，与 TS 同维度）。
- **落盘流程（ADR-023）**：写入 → 命令验证 → 失败回滚 + TOCTOU 预检。⚠️ 此前的「先验证后写入」实现被验收审计证伪（typecheck 检查的是旧文件），已修正；第二轮独立审计已复测通过（见下方「第二轮审计收尾」），全量测试于 2026-12-15 复跑 **74/74 通过**。
- **自动修复跨语言**：Python 的常量提取已实测 —— 同值多处只提一个常量、行尾注释不被破坏、diff 为整文件行级 LCS（修掉了「新增行重复渲染」的 diff 缺陷）。
- **CLI**：`scan` / `fix` / `conventions` / `metrics`，Markdown 与 JSON 报告。
- **测试**：27 个测试覆盖（21 单元 + 6 MCP 端到端）约定提取、证据门槛、打分与收缩先验、选取顺序（全局分数序 / 规则配额 / 历史参与排序）、行内抑制、基线指纹稳定性、diff 渲染与验证拦截。

已补齐（2026-12-12 晚）：

- **规则 9 条落地**：约定违反 / 跨层 / 魔法数字 / 长函数 / 重复代码（只报归一化后完全一致）/ any / 缺错误处理 / 死导出 / 缺测试。所有规则遵守同一个纪律：**不确定就丢弃**（死导出只对引用分析跑过的符号报；重复代码不报模糊相似）。（表中 deep-nesting / import-consistency 两条**未实现**，已标出。）
- **离线评测工具**（`code-review eval`）：与人工标注对比产出 precision / recall，内置 ESLint 对照组计算（`--labels expected.json`）。fixture 回归基线 precision 1.000 / recall 1.000。
- **MCP server**（`src/mcp-server.ts`）：8 个工具（scan_project / explain_finding / propose_fix / apply_fix / verify_fix / get_metrics / rule_history / record_decision），report 24h TTL，findings 用 id 引用。6 个端到端 MCP 测试覆盖「未授权不写盘」「非确定性改法明确拒绝」。

已补齐（2026-12-12 深夜）：

- **Python 适配器**（原 v3 提前）：`py_facts.py`（stdlib ast）+ TS 侧合并，符号/引用/导入边/字面量/await 全量事实；测试索引支持 `test_*.py` 命名约定。
- **真实仓库评测**（某 Python 项目仓库）：
  - 首轮 12 条中 1 条误报（参数默认值）+ 早期版本的布局数值噪音 —— **评测直接抓出了 2 个规则缺陷**（违反「纯审美不报」硬约束），修复后 **precision 1.000（12/12，单评审者人工复核）**。
  - 评测产物（报告与标注）属于被测项目数据，不随本仓库分发。

尚未落地：

- **验收标准第 7 条（对照组）**：lint-demo 合成演示已执行（双场景：默认独有视图 / --force-rule 互补视图），结果见 `docs/eval-lint-demo.md`；**真实仓库上仍未评估（Pending）**。
- **测试执行状态（2026-12-15）**：单元 + MCP 端到端 + 文档状态 + Python 边界 + 规则包/验证通道/只读卫生/硬化回归 **74/74 通过**；fixture 精度评测 precision 1.000（`docs/eval-lint-demo.md`）。**仍待完成**：真实仓库对照实验（**Pending**，见验收第 7 条）——已评测的真实仓库没有任何 linter（无 ESLint / ruff / flake8 / pylint），对照组判据**未被评估，不能当作通过**，需要一个「已有 linter 的仓库」才能跑；独立人工复核（单评审者标注，未经独立复核）。
- 验收标准第 1 条只完成 1/2 个仓库，且标注是单评审者（Agent 自审），未经独立人工复核。
- `structure/layer-violation` 的目录自动推导（目前只认文档与 .reviewrc 显式声明）。
- v2 自进化（权重升降权）：信号入口 `record_decision` 已就位。

### 验收审计修正（2026-12-12；第二轮审计已复测第 3、7 条，全量测试 2026-12-15 复跑 74/74）

独立验收审计发现并已修复：

1. **自动修复写坏代码**（验收第 3 条 fail）：无 import 文件常量插入点错位（插进函数/类体）+ typecheck 验的是未修改的旧文件 + BOM 偏移错位。→ 修复：插入锚点为 0 时插文件开头；落盘流程改为写入→验证→回滚（ADR-023）；编辑偏移统一无 BOM 体系。
2. **对照组假通过**（验收第 7 条 fail）：runEslint 没接住非零退出码把「发现问题」判成「不可用」；覆盖判定按配置写法而非命中位置。→ 修复：tryRun 捕获 stdout；`matchOverlap` 按 linter 实际命中位置（同文件同行 ±2）判定。
3. **Python 漏报**：adapter 映射丢了 inCondition/scope。→ 修复。
4. **签名不拦截**：篡改的签名包规则照跑。→ 修复：签名未通过的包不进引擎。
5. **单规则封顶按输出顺序**：最高分被丢。→ 修复：按分数取前 N。
6. **约定提取误读文档语境**：ADR 背景描述被当现行约定。→ 修复：只认约定目录/文件（DESIGN §5）。
7. **missing-test 风险排序**：大而复杂的无测试文件被封顶挤掉。→ 修复：按复杂度/体量分级 + 封顶放宽到 8。
8. **MCP apply_fix TOCTOU**：不校验磁盘仍等于补丁基线。→ 修复 + 端到端测试。
9. **lint-demo 配置语法错误**（嵌套双引号）。→ 修复。

### 第二轮审计收尾（2026-12-12）

第二轮独立审计复测结论：第 3 条（自动修复写坏代码）与第 7 条（对照组假通过）**修复已验证通过**，回滚通道实测生效，error/warn 配置写法不再翻转判定。收尾遗留 3 处编译错误（旧名 verifyChanges / 遗留变量 coveredByEslintRules）与 1 条测试 fixture 缺配置，已修复：

- `cli.ts` / `index.ts` / `eval.ts` 的旧引用清理完毕；
- MCP `write=true` 测试补 `.reviewrc` typecheck 命令（此前测试自己缺配置导致 skipped→拒绝写盘）；
- 标注补全：真实仓库 +4（Python 阈值发现，审计逐条核过行号）、sample-project +1（panel.ts 缺测试）；lint-demo 两份标注经审计数据核对已完整（7/7、10/10 全命中）。真实仓库标注文件属被测项目数据，不随本仓库分发。

**标注口径说明**：`refactor/magic-number` 等规则带单规则显示上限（maxPerInvocation），评测的 recall 会被上限压低（真实发现但未进报告的记 FN）；验收判据 #1 只要求 precision ≥ 0.8，上限是报告 UX 策略而非检出能力，评测口径待后续统一。

### v0 明确不做

MCP server、LLM 参与、自进化权重、多语言、CI 阻塞、规则包市场。

---

## v0.5 — MCP server + Skill（代码已完成）

- MCP server：8 个工具（scan_project / explain_finding / propose_fix / apply_fix / verify_fix / get_metrics / rule_history / record_decision），report 24h TTL，findings 用 id 引用；6 个端到端测试。
- Skill（`skill/code-review/SKILL.md`）：交互层 —— 何时调哪个工具、三段式措辞、只有 apply_fix 需要写盘授权、拒绝要回流 record_decision。
- Expert（`expert/code-review-expert.md`）：人格层 —— 判断、追问、解释；薄到换客户端不心疼。

---

## v1 — 交互闭环 + CI advisory + LLM 提案层（代码已完成）

- CI advisory：`scan --fail-on high` 以退出码 1 通知 CI，是否阻塞由 CI 配置决定（advisory，不硬拦）。
- 指标趋势：`get_metrics` / `metrics`（快照 + 规则统计）。
- LLM 提案层（ADR-020）：`propose-llm --finding <id>`；最小片段出网、完整文件回传、**api-diff + typecheck + test** 验证不过不写盘；出网配置只认用户侧环境变量 `CODE_REVIEW_*`（2026-12-15 安全修正，见 ADR-020 附注），默认关。
- 对话流：Skill 定义 扫 → 解释 → 提议 → 拍板 → 应用 → 验证 → 回流。

---

## v2 — 自进化闭环（代码已完成，见 ADR-021）

`code-review evolve` 默认影子运行，`--apply --yes` 才生效，`--rollback` 撤销；权重进入打分（weightFactor ∈ [0.5, 1.5]），不改变证据门槛。护栏（缺一不可）：

- 新规则冷启动用收缩先验，**不得被静默降权**；
- 单次权重变动上限 ±20%；
- **先影子运行**：只输出「建议的权重 diff」供人确认，不自动生效；
- 权重变更写入 Journal，可回滚；
- 采纳信号只作为加权项之一，**不覆盖 correctness 类证据门槛**；
- 规则 ID 稳定，重命名/拆分时历史迁移，不丢采纳数据。

---

## v3 — 多语言与规则包（代码已完成；市场为外部分发，不在本仓库）

- Python adapter：已完成（原计划提前，ADR-017）。
- 数据声明 DSL：`rulepacks/*.json`（8 种 matcher、zod 校验、整包拒绝），编译成 pack: 前缀规则，见 ADR-022。
- 包签名：ed25519（canonical JSON），`rulepacks verify --pubkey`。
- **规则包市场**：属外部分发基础设施，本仓库只做包格式与签名校验，不自建 registry。
- 演化树可视化：维持延后（依赖 v2 的权重历史积累）。

---

## 明确延后的原始灵感

| 原始灵感 | 处理 | 理由 |
|---|---|---|
| 演化树可视化 | **延后到 v3+** | 依赖可回滚的演化链与权重历史，v2 之前没有数据可看 |
| 多代遗传 | **降级为实验分支** | 与「最小改动」目标直接冲突，遗传式重写易产出怪异风格；产物不自动进主线 |
| 对手基线 | **升级为 v0 验收条件** | 不是可选炫技点，是证明差异化真实存在的唯一手段 |

---

## 失败判据（Kill Criteria）

出现以下任一情况，先停下重新审视定位，而不是继续加功能：

1. 真实仓库上 precision 长期低于 0.6，且调证据门槛也提不上去。
2. 自动修复引入过无法被 typecheck/test 发现的语义 bug。
3. 用户连续两次会话主动关闭或忽略本工具的输出。
4. 自进化闭环的权重调整**无法证明**提升了 precision（只有主观变好）。
5. 维护成本超过收益：每加一条规则都要改三个以上文件才能稳定工作。
6. 对照组检验长期显示「ESLint 也能覆盖」的比例高于 40%，说明差异化路线走不通。
