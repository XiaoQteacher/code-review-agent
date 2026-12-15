# code-review-agent

> **证据驱动的代码智能分析引擎。** 把代码审查从「人读代码发现问题」变成「机器结构化发现问题、并给出机器能验证的改法」。
>
> [English](README.md) | **中文**

![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node-%E2%89%A520-5FA04E?style=flat-square&logo=node.js&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-8_tools-8A2BE2?style=flat-square)
![Tests](https://img.shields.io/badge/tests-74%2F74%20passing-2E7D32?style=flat-square)

---

## 1. 它要解决的真问题

大多数 AI 代码审查工具回答了一个没人问的问题：*「这段代码好不好？」*。输出是一整面意见——*「这里建议重构」*、*「可以考虑抽个函数」*、*「这段看起来比较脆」*。结果是每次都踩同样的三个坑：

| 失效模式 | 用户实际拿到的东西 | 为什么在真实项目里失效 |
|---|---|---|
| **只有意见没有证据** | 一句含糊的建议 | 用户无从判断该不该动手，于是忽略 |
| **只有意见没有改法** | 一段问题描述 | 活儿还得自己干，等于没帮上忙 |
| **噪音** | `建议用 const`、`建议补个注释` | 第二次运行用户就关掉了——连有用的信号一起丢掉 |

本工具建立在相反的契约上：**每条发现都必须带可核验的证据链；每个改法都必须先过机器检查才能落盘；凡是证明不了的，宁可丢弃也不上报。**

## 2. 定位：与 ESLint 互补，而不是对抗

重造 linter 生态是一场必输的赛局——几百条样式规则早已被覆盖得很好。所以本项目明确不在这块 competes，转而划清一条责任边界：

| | ESLint | code-review-agent |
|---|---|---|
| **要不要报** | 由项目配置决定；已被覆盖的规则类型本工具**默认不报** | 独占地带：项目约定、跨层调用、重复代码、死导出、缺测试 |
| **怎么改** | 不提供 | 每条发现给 unified diff，**或者**明确说明为什么不能自动改 |
| **证据形态** | 规则命中 | 证据链 + 可解释排序 + 历史采纳率 |
| **信任模型** | 信任 linter | Fail-closed：未验证即拒绝，而非仅告警 |

- **我们做**：需要跨文件 / 跨层推理、需要读懂项目**自己写下的**约定、且能用一个可验证的改动收口的发现。
- **我们不做**：样式 lint、依赖 CVE、SAST 安全扫描、纯审美建议。永远不做。
- **与 ESLint 的关系**：读它的配置与结果作为**事实源**，绝不重造。ESLint 已覆盖的规则类型，本工具默认让路。

## 3. 架构：四层，一条信任方向

```mermaid
flowchart LR
  subgraph Obs[Observer · 只产事实]
    O1[ts-morph 符号表]
    O2[跨文件引用图]
    O3[模块依赖边]
    O4[约定提取]
    O5[ESLint 配置与结果]
    O6[Python 适配器 · stdlib ast]
  end
  subgraph Jud[Judge · 确定性判断]
    J1[证据门槛]
    J2[9 条内置规则]
    J3[规则包 · JSON DSL]
    J4[可解释打分]
    J5[全局分数序]
  end
  subgraph Rew[Rewriter · 可验证改动]
    R1[确定性 codemod]
    R2[ast-equivalence / api-diff]
    R3[typecheck / test 跑在磁盘上]
    R4[写入 → 验证 → 回滚]
  end
  subgraph Mem[Journal · 记忆]
    M1[扫描快照]
    M2[采纳 / 拒绝]
    M3[权重变更 · 可回滚]
  end
  Obs --> Jud --> Rew
  Jud -. history 因子 .-> Mem
  Mem -. 加权排序 .-> Jud
```

| 层 | 职责 | 硬规矩 |
|---|---|---|
| **Observer** | 解析源码、符号、引用、依赖、约定、linter 事实 | **只产事实**，绝不下判断 |
| **Judge** | 事实 + 规则 + 项目约定 → 结构化发现 | 填不满证据栏的候选被**丢弃**，而不是被软化 |
| **Rewriter** | 产出补丁，再由框架验证它 | 成败由**框架**判定，规则不给自己打分 |
| **Journal** | 扫描快照、采纳历史、权重变更 | 只影响**排序**，绝不参与正确性门槛 |

### 证据门槛

每类发现都有最低证据要求。填不满的候选在进入报告之前就被丢掉：

| 类别 | 必需证据 |
|---|---|
| `correctness` | `call-path` |
| `performance` | `complexity` |
| `security` | `call-path` |
| `maintainability` | `convention-doc` **或** `cross-reference` **或** `complexity` |

### 可解释打分

每条发现的最终分数是五个因子的透明乘积——没有隐藏模型，没有说不清的 reranker：

```
score = severityWeight × evidenceStrength × fixabilityFactor × historyFactor × weightFactor
```

| 因子 | 含义 | 区间 |
|---|---|---|
| `severityWeight` | 类别 × 严重度 | 0.8 – 12 |
| `evidenceStrength` | 最强证据类型 + 证据链加成 | 0.5 – 1.5 |
| `fixabilityFactor` | `safe` 1.2 / `review-required` 1.0 / `manual` 0.8 / `none` 0.7 | 0.7 – 1.2 |
| `historyFactor` | 贝叶斯收缩后的采纳率 | 0.7 – 1.3 |
| `weightFactor` | 自进化学到的规则权重 | 0.5 – 1.5 |

最终选取是**严格全局按分数降序**——不做规则配额重排，所以「按影响排序」这句话不会变成谎言。想防单条规则刷屏，规则自己限产（`maxPerInvocation`），报告里展示规则分布，让「哪条规则在刷屏」成为可见事实，而不是靠偷偷重排掩盖。

## 4. 内置规则

| 规则 ID | 查什么 | ESLint 覆盖情况 | 自动修复 |
|---|---|---|---|
| `project/convention-violation` | 违反**项目自己写下的**约定（`AGENTS.md`、`CLAUDE.md`、`CONTRIBUTING.md`、`.reviewrc`、tsconfig paths） | 不能——必须读文档 | 否（语义类） |
| `structure/layer-violation` | 上层直接依赖下层 | 不能——需要依赖图 | 否（语义类） |
| `refactor/duplicate-code` | 跨文件归一化后完全一致的代码块 | 基本不能 | 否（语义类） |
| `refactor/dead-export` | 导出但全项目无人引用 | 部分（knip 之类是独立工具） | 否（语义类） |
| `quality/missing-test` | 有实现但找不到对应测试 | 不能 | 否（语义类） |
| `correctness/missing-error-handling` | 未处理的 `await` / promise 路径 | 部分（需 type-aware lint） | **永不**自动补 `catch` |
| `refactor/long-function` | 体长 / 圈复杂度超限 | 能（`complexity`） | 否 |
| `type/any-abuse` | 显式 `any` | 能（`no-explicit-any`） | 否 |
| `refactor/magic-number` | 出现在**阈值或语义位置**的魔法数字 | 能（`no-magic-numbers`） | **能**——提取具名常量 |

两条刻意的设计约束值得单独说明：

1. **独占的五条规则没有自动修复。** 约定违反、跨层调用、重复代码、死导出、缺测试都需要语义理解。假装能做只会产出危险的 diff，所以工具会明确说明必须由人或 LLM 提案来收口——而那份提案同样要过框架验证。
2. **魔法数字只在它该出现的地方报。** `setTimeout(f, 4000)` 里的 `4000` 是隐患；定价函数里的 `0.9` 是业务常量。规则只报阈值位置与语义位置，有名字的常量一律不报。

## 5. 规则包：声明式、可签名、可分发

团队可以把自己的约定当**数据**而不是代码来分发（`rulepacks/*.json`）：

```json
{
  "name": "team-baseline",
  "version": "1.0.0",
  "languages": ["ts", "tsx", "js", "jsx", "py"],
  "rules": [
    {
      "id": "no-eval",
      "category": "security",
      "severity": "high",
      "impact": "规则包禁止 eval：不可信输入进入 eval 等于交出代码执行权",
      "fixability": "manual",
      "match": { "kind": "forbid-symbol", "symbol": "eval" }
    }
  ]
}
```

| 匹配器 | 用途 |
|---|---|
| `forbid-symbol` | 禁止某个符号 / 外部调用 |
| `require-naming` | 对指定目标强制命名约定 |
| `require-import-prefix` | 要求导入使用指定前缀 |
| `forbid-import-prefix` | 禁止导入使用指定前缀 |
| `max-complexity` / `max-lines` / `max-params` | 阈值类约束 |
| `forbid-layer-edge` | 禁止特定的「上层 → 下层」依赖边 |

分发安全是端到端强制的：

- 用严格 schema 校验——**不合法的包整包拒绝**，绝不做部分加载。
- `ed25519` 签名对着**绝不来自被审仓库**的受信公钥校验（`--pubkey` 或 `CODE_REVIEW_RULEPACK_PUBKEY`）。
- **签名验证不通过的包，规则一律不进引擎。** 被篡改的规则绝不允许生效。
- 签名与验签作用于**同一个对象**：落盘的原始 manifest 去掉 `signature` 字段。schema 的默认值绝不会被悄悄折进被签名的字节里。
- `rulepacks verify` 遇到未验证或非法包时**退出码为 1**——可以直接当 CI 闸门用。

## 6. MCP server：引擎，开放给任意 Agent

```json
{
  "mcpServers": {
    "code-review": {
      "command": "node",
      "args": ["/absolute/path/to/code-review-agent/dist/mcp-server.js"]
    }
  }
}
```

| 工具 | 用途 | 会写盘吗 |
|---|---|---|
| `scan_project` | 扫描项目，返回 `report_id` 与发现列表 | **不会**——契约上只读 |
| `explain_finding` | 展开单条发现：证据链、后果、可修复性 | 不会 |
| `propose_fix` | 为某条发现生成 unified diff | 不会 |
| `apply_fix` | 应用补丁 | **仅在显式 `write=true` 授权后** |
| `verify_fix` | 重扫并在同口径下对比改前/改后 | 不会 |
| `get_metrics` | 扫描历史与快照趋势 | 不会 |
| `rule_history` | 各规则采纳 / 拒绝统计 | 不会 |
| `record_decision` | 把采纳/拒绝决策回流到 Journal | 会——失败时如实返回 `recorded: false` |

报告 24 小时过期；发现一律用 id 引用，绝不把正文塞进上下文。`verify_fix` 会沿用**原扫描的 severity / rule 过滤条件**重扫，保证前后真正可比，并拒绝跨项目根目录对比。

## 7. 安全模型：构造上就是 fail-closed

这是工程工具和演示脚本的分水岭：

| 保证 | 机制 |
|---|---|
| **默认只读** | 写盘必须显式授权；除非传 `--journal`，扫描不向被审仓库写任何东西 |
| **skipped 不等于通过** | 无法执行的验证项记为 `skipped`，补丁被**拒绝** |
| **验证看到的是真改动** | 落盘流程是**写入 → 命令验证 → 失败回滚**。先验证后写入验的是旧文件——这个坑本项目踩过并修掉了 |
| **不会假「等价」** | 源码无法解析时（语法错误、Python 解释器不可用），结构检查返回 **fail**，而不是拿两张空表面比出 pass |
| **不会并发写坏** | TOCTOU 预检：磁盘内容与补丁基线不一致即拒绝写入 |
| **不可信仓库偷不走你的密钥** | LLM 配置**只从用户侧环境变量读取**，绝不读被审仓库的 `.reviewrc`；密钥变量名必须符合白名单（`_KEY` / `_TOKEN` / `_SECRET`） |
| **不可信规则跑不起来** | 签名验证不通过的规则包不进引擎，并给出显著告警 |
| **恶意 ruleId 污染不了原型** | Journal 的读写只碰自有属性；`__proto__` / `constructor` / `prototype` 被拒绝 |
| **写操作会自报失败** | Journal 写入返回成功/失败，失败信息传递给调用方而不是被静默吞掉 |

> **关于 AST 等价性的边界**：它是**结构等价代理**，不是语义等价的证明。它能挡住「导出面变了」「函数被删了」「语句数变了」，**挡不住**返回值被改。语义安全最终依赖项目自己的类型检查与测试。这一区分写在文档里，不是藏起来。

## 8. 快速上手

```bash
npm install
npm run build        # tsc + 把 Python 适配脚本复制进 dist/
npm test             # 74 个测试（单元 + MCP 端到端）

# 扫描：产出按影响排序的发现；默认只读，--journal 才记录快照
node dist/cli.js scan ./repo --format md --severity high --limit 10

# 只看某条规则 / 忽略基线
node dist/cli.js scan ./repo --rule project/convention-violation --no-baseline

# 把当前发现写成基线，之后只报新增
node dist/cli.js scan ./repo --update-baseline

# 查看本项目提取到的约定（调试约定提取器用）
node dist/cli.js conventions ./repo

# 自动修复（默认 dry-run；--write 只在验证全绿后落盘）
node dist/cli.js fix ./repo --rule refactor/magic-number --write

# 规则采纳/拒绝统计
node dist/cli.js metrics ./repo

# CI advisory：达到阈值以退出码 1 通知 CI（阻不阻塞由 CI 决定）
node dist/cli.js scan ./repo --fail-on high

# LLM 提案（opt-in，配置只认用户侧环境变量）
#   CODE_REVIEW_ALLOW_REMOTE=1 CODE_REVIEW_LLM_ENDPOINT=... CODE_REVIEW_LLM_MODEL=... \
#   CODE_REVIEW_LLM_ENV_KEY=MY_API_KEY
node dist/cli.js propose-llm ./repo --finding <finding-id>

# 自进化（v2）：默认影子运行；--apply --yes 才生效；--rollback 撤销
node dist/cli.js evolve ./repo

# 规则包（v3）：rulepacks/*.json 声明式 DSL + ed25519 签名校验
node dist/cli.js rulepacks verify ./repo --pubkey team.pub.pem   # 未验证/非法包退出码 1

# 离线评测：precision/recall + 现有 linter 对照组
node dist/cli.js eval ./repo --labels expected.json --format md
```

### 项目配置（项目根的 `.reviewrc`）

```json
{
  "verify": {
    "typecheck": "npm run typecheck",
    "test": "npm test"
  },
  "ruleOverrides": {
    "refactor/magic-number": true
  },
  "conventionSeverity": {
    "require-naming": "low"
  }
}
```

### 作为 MCP server 运行

```bash
node dist/mcp-server.js      # stdio 传输
```

## 9. 评测：可追溯的精确率

```bash
node dist/cli.js eval ./repo --labels expected.json --format md
```

评测输出分规则的 **precision / recall**，以及与现有 linter 的**对照组**（TS/JS 为 ESLint，Python 为 ruff / flake8 / pylint）。覆盖判定按**实际命中位置**（同文件、同行 ±2、规则映射一致）——不按 linter 配置的写法，所以把 `error` 改成 `warn` 翻不动结论。

| 场景 | 结果 | 含义 |
|---|---|---|
| 默认视图（ESLint 优先） | precision 1.000 / recall 1.000；linter 覆盖 **0.0%**；**7** 条人工确认的独有发现 | 差异化是真的：我们报的没有一条是 ESLint 能覆盖的 |
| 强制视图（`--force-rule`，ESLint 让路） | linter 覆盖 **41.7%**；独有发现仍是同样 **7** 条 | 量化「让 ESLint 先走」这条策略到底买到了什么，并证明独有集合与 linter 面完全正交 |

**这些数字的诚实范围**：它们是在本仓库自带的**合成 fixture** 上测得的（见 [docs/eval-lint-demo.md](docs/eval-lint-demo.md)）。**真实仓库**上的对照实验与**独立人工复核**仍是 **Pending**，并在 [ROADMAP](docs/ROADMAP.md) 里如实记录。本仓库不宣称任何无法复现的生产环境表现。

## 10. 支持的语言

| 语言 | 前端 | 注意事项 |
|---|---|---|
| **TypeScript / JavaScript** | ts-morph（编译器级符号与类型信息） | — |
| **Python** | 标准库 `ast` 子进程（`src/adapters/py_facts.py`） | 引用计数按「名字出现次数」近似，**动态用法可能被低估**。因此 `dead-export` 采取保守策略，且永不自动修 |

## 11. 文档地图

| 文档 | 内容 |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | 四层架构、数据模型、规则接口、打分公式、噪音治理、权限模型、MCP 工具集 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | v0–v3 范围、每版验收标准、状态词汇表、失败判据 |
| [docs/ADR.md](docs/ADR.md) | 23 条决策记录，含被否掉的方案与理由 |
| [docs/eval-lint-demo.md](docs/eval-lint-demo.md) | 对照组评测报告（合成 fixture） |
| [docs/整改方案-2026-12-15.md](docs/整改方案-2026-12-15.md) | 整改方案：事务化落盘、MCP 幂等、环境变量清洗 |
| [docs/裁定记录-源码审计-2026-12-15.md](docs/裁定记录-源码审计-2026-12-15.md) | 外部源码审计的裁定台账——逐条分类并附文件级证据 |
| [docs/灵感存档.md](docs/灵感存档.md) | 原始灵感存档 |

## 12. 项目状态

| 状态 | 含义 |
|---|---|
| Implemented | 代码已实现 |
| Unit-tested | 有自动化测试覆盖 |
| Evaluated (fixture) | 已在本仓库合成 fixture 上评测 |
| Evaluated (real repo) | 已在真实仓库上评测 |
| Independently verified | 经独立人员或独立流程复核 |
| Production-ready | 达到日常使用的验收标准 |

**当前总状态**：Implemented + Unit-tested + Evaluated (fixture)。
**待完成**：Evaluated (real repo) 与 Independently verified。

设计与决策已全部落定（见 [ADR](docs/ADR.md)）；**v0–v3 代码已完成并可运行**。已验证项：编译 + **74/74 测试**（2026-12-15 复跑）、**合成 fixture** 评测（precision 1.000，对照组结果见 [docs/eval-lint-demo.md](docs/eval-lint-demo.md)）。**待完成（Pending）**：真实仓库对照实验、独立人工复核——尚未完成，不得视为通过。分能力状态与诚实缺口见 [ROADMAP](docs/ROADMAP.md)。

### 已知限制

把这些写在前面是产品的一部分，不是道歉：

- 动态派发（反射、注册表、运行时拼出来的名字）可能藏住真实用法——工具选择**少报**而不是猜。
- 测试全绿不等于业务正确。工具保证的是**结构与契约**，语义仍要靠你的测试兜底。
- Python 的分析精度低于 TypeScript（标准库 `ast`、基于名字的引用近似）。
- 约定提取读的是自然语言：只被暗示、没被写下来的约定它发现不了，散文型文档也容易产生噪音。
- 规则包有 schema 校验与签名保护，但**市场本身不在本仓库范围内**——这里只提供格式与校验，不建 registry。

## 13. 参与贡献

```bash
npm install
npm run typecheck        # 源码类型检查
npm run typecheck:tests  # 测试类型检查
npm run build            # tsc + 复制 Python 适配脚本进 dist/
npm test                 # 74 个测试（单元 + MCP 端到端）
```

贡献约定：

1. **证据优先。** 没有可核验证据链的发现不允许合入。
2. **不确定就丢弃，而不是软化。** 证明不了就不报。
3. **规则不给自己验证。** 检查由框架统一执行，规则只声明自己需要什么。
4. **不报审美问题。** 样式归 ESLint。
5. **公开数字必须可追溯。** 本 README 里的每个指标都指向本仓库内的一份实物。

## 14. 许可证

**尚未声明。** 本仓库已公开，但还没有许可证文件——MIT / Apache-2.0 / 保留所有权利，
这是维护者的决定，不该由工具替人做。在 `LICENSE` 文件提交之前，本项目不授予任何权利，
代码按**保留所有权利**处理。发布清单（npm 策略、发布自动化、CI）记录在 [docs/整改方案-2026-12-15.md](docs/整改方案-2026-12-15.md)。

---

*把代码审查做成一个工程流程，而不是一次对话——这是这个项目的出发点。*
