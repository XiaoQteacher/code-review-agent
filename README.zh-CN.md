# 项目代码审查 Agent

> 把代码审查从「人读代码发现问题」变成「机器结构化发现问题、并给出机器能验证的改法」。
>
> [English](README.md) | **中文**

## 要解决的三个通病

1. **只有意见没有证据** — 说「这里建议重构」，用户无法判断该不该改。
2. **只有意见没有改法** — 要用户自己动手，等于没帮上忙。
3. **噪音** — 一旦开始报「建议用 const」「建议加注释」，用户第二次就关掉了。

## 核心定位

**以跨文件语义与项目约定为主，样式类问题交给 ESLint。**

分工不是「谁报问题」，而是**「谁负责改」**：

| | ESLint | 本工具 |
|---|---|---|
| 要不要报 | 由项目配置决定；已启用的规则类型，本工具默认不报 | 独占类：项目约定、跨层调用、重复代码、死导出、缺测试 |
| 怎么改 | 不提供 | 每条发现都给 diff，或明确说明为什么不能自动改 |
| 证据形态 | 规则命中 | 证据链 + 可解释排序 + 历史采纳率 |

- **我们做**：需要跨文件/跨层推理、需要读懂项目自身约定、需要给出可验证改法的发现。
- **我们不做**：样式 lint、依赖 CVE、SAST 安全扫描、纯审美建议。
- **与 ESLint 的关系**：读它的配置与结果作为**事实源**，而不是重造它。

## 一句话形态

**MCP 当引擎、Skill 当交互、Expert 当人格。**

规则与检测逻辑只有一份实现（MCP server），交互与说话方式在 Skill，人格、追问与解释在 Expert。

## 差异化

1. 每条发现附带**证据链**：`file:line` + 具体后果 + 可验证的改法，而不是一句评价。
2. 每条发现附带**「这条建议历史上被采纳过多少次」**，随使用持续变准。

## 快速上手（CLI）

```bash
# 扫描：产出按影响排序的发现（Markdown 或 JSON）
code-review scan ./repo --format md --severity high --limit 10

# 只看某条规则 / 忽略基线
code-review scan ./repo --rule project/convention-violation --no-baseline

# 把当前发现写成基线，之后只报新增
code-review scan ./repo --update-baseline

# 查看本项目提取到的约定（调试约定提取器用）
code-review conventions ./repo

# 自动修复（默认 dry-run；--write 只在验证全绿后落盘）
code-review fix ./repo --rule refactor/magic-number --write

# 规则采纳/拒绝统计
code-review metrics ./repo

# CI advisory：达到阈值以退出码 1 通知 CI（阻不阻塞由 CI 决定）
code-review scan ./repo --fail-on high

# LLM 提案（v1）：默认不出网，需 .reviewrc 显式 llm.allowRemote=true；
# 提案必须过 api-diff + typecheck + test 才能 --write
code-review propose-llm ./repo --finding <finding-id>

# 自进化（v2）：默认影子运行；--apply --yes 才生效；--rollback 撤销
code-review evolve ./repo

# 规则包（v3）：rulepacks/*.json 声明式 DSL；--pubkey 校验 ed25519 签名
code-review rulepacks ./repo --pubkey team.pub.pem

# 离线评测：precision/recall + 现有 linter 对照组
code-review eval ./repo --labels expected.json --format md
```

改写验证配置写在项目根的 `.reviewrc`：

```json
{
  "verify": {
    "typecheck": "npm run typecheck",
    "test": "npm test"
  }
}
```

未配置 `typecheck` 时验证项记为 skipped，**skipped 不等于通过**，补丁会被拒绝写盘。

## 作为 MCP server 接入任意 Agent

```bash
npm run mcp        # 或构建后：node dist/mcp-server.js
```

```json
{
  "mcpServers": {
    "code-review": {
      "command": "npx",
      "args": ["tsx", "src/mcp-server.ts"]
    }
  }
}
```

暴露 8 个工具：`scan_project` / `explain_finding` / `propose_fix` / `apply_fix`（写盘需显式授权）/ `verify_fix` / `get_metrics` / `rule_history` / `record_decision`。报告 24 小时过期，发现一律用 id 引用。

## 支持的语言

- **TypeScript / JavaScript**（ts-morph）
- **Python**（stdlib `ast`，经 `src/adapters/py_facts.py` 产事实）

## 安全模型（为什么可以信任补丁）

- 默认**只读**；写盘必须显式授权。
- 落盘流程：**写入 → 验证 → 失败回滚**（结构检查在写入前，typecheck/test 在补丁后代码上执行），并含 TOCTOU 预检。
- **skipped 不算通过**：未验证的补丁直接拒绝。
- 规则包签名验证不通过的，规则一律不进引擎。

## 开发

```bash
npm install
npm run typecheck        # 源码类型检查
npm run typecheck:tests  # 测试类型检查
npm run build            # tsc + 复制 Python 适配脚本进 dist
npm test                 # 36 个测试（单元 + MCP 端到端）
```

## 文档地图

| 文档 | 内容 |
|---|---|
| [docs/DESIGN.md](docs/DESIGN.md) | 四层架构、数据模型、规则接口、排序公式、噪音治理、权限模型、MCP 工具集 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | v0–v3 范围、每版验收标准、失败判据 |
| [docs/ADR.md](docs/ADR.md) | 决策记录，含被否掉的方案与理由 |
| [docs/灵感存档.md](docs/灵感存档.md) | 原始灵感存档 |

## 评测（对照组与精度）

```bash
code-review eval ./repo --labels expected.json --format md
```

输出 precision / recall（分规则）+ 对照组：本工具的发现中现有 linter（TS/JS 为 ESLint，Python 为 ruff/flake8/pylint）**按实际命中位置**也能覆盖的比例。验收标准要求该比例 < 20% 且存在人工确认的独有增量。

## 状态

设计与决策已全部落定（见 [ADR](docs/ADR.md)）；**v0–v3 代码已完成并可运行**，全套验证通过（编译、36 个测试、精度与对照组评测）。实现状态与遗留缺口见 [ROADMAP](docs/ROADMAP.md)。
