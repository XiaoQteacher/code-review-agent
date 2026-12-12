import { describe, it, expect, beforeAll, afterAll } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const projectRoot = path.resolve(__dirname, "..");
const fixture = path.join(projectRoot, "tests", "fixtures", "sample-project");

describe("MCP server：引擎层的对外形态", () => {
  let client: Client;
  let transport: StdioClientTransport;

  beforeAll(async () => {
    transport = new StdioClientTransport({
      command: "npx",
      args: ["tsx", "src/mcp-server.ts"],
      cwd: projectRoot,
      stderr: "ignore",
    });
    client = new Client({ name: "smoke", version: "0.0.1" });
    await client.connect(transport);
  }, 60000);

  afterAll(async () => {
    await client?.close();
  });

  it("暴露设计文档 §10 的全部工具", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(
      [
        "apply_fix",
        "explain_finding",
        "get_metrics",
        "propose_fix",
        "record_decision",
        "rule_history",
        "scan_project",
        "verify_fix",
      ].sort(),
    );
  });

  it("scan_project 产出 report_id 与带证据的发现", async () => {
    const res = await client.callTool({
      name: "scan_project",
      arguments: { path: fixture, no_baseline: true, limit: 20 },
    });
    const payload = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(payload.report_id).toMatch(/^rep_/);
    expect(payload.findings.length).toBeGreaterThan(0);
    const f = payload.findings[0];
    expect(f).toHaveProperty("impact");
    expect(f).toHaveProperty("score");
    expect(f).toHaveProperty("fixability");
  });

  it("explain_finding 展开证据链", async () => {
    const scan = await client.callTool({
      name: "scan_project",
      arguments: { path: fixture, no_baseline: true, limit: 20 },
    });
    const payload = JSON.parse((scan.content as Array<{ text: string }>)[0]!.text);
    const findingId = payload.findings[0].id;
    const res = await client.callTool({
      name: "explain_finding",
      arguments: { report_id: payload.report_id, finding_id: findingId },
    });
    const explained = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(explained.evidence.length).toBeGreaterThan(0);
    expect(explained.why_it_matters).toBeTruthy();
    expect(explained.fixability_note).toBeTruthy();
  });

  it("propose_fix：只有确定性改法的规则给 diff，其余明确拒绝", async () => {
    const scan = await client.callTool({
      name: "scan_project",
      arguments: { path: fixture, no_baseline: true, limit: 50 },
    });
    const payload = JSON.parse((scan.content as Array<{ text: string }>)[0]!.text);
    const magic = payload.findings.find((f: { ruleId: string }) => f.ruleId === "refactor/magic-number");
    expect(magic).toBeTruthy();
    const res = await client.callTool({
      name: "propose_fix",
      arguments: { report_id: payload.report_id, finding_id: magic.id },
    });
    const patch = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    expect(patch.auto_fixable).toBe(true);
    expect(patch.diff).toContain("SET_TIMEOUT");

    const semantic = payload.findings.find(
      (f: { ruleId: string }) => f.ruleId === "project/convention-violation",
    );
    const res2 = await client.callTool({
      name: "propose_fix",
      arguments: { report_id: payload.report_id, finding_id: semantic.id },
    });
    const rejected = JSON.parse((res2.content as Array<{ text: string }>)[0]!.text);
    expect(rejected.auto_fixable).toBe(false);
    expect(rejected.reason).toContain("不提供确定性改法");
  });

  it("apply_fix：未授权只演练验证，不写盘", async () => {
    const scan = await client.callTool({
      name: "scan_project",
      arguments: { path: fixture, no_baseline: true, limit: 50 },
    });
    const payload = JSON.parse((scan.content as Array<{ text: string }>)[0]!.text);
    const magic = payload.findings.find((f: { ruleId: string }) => f.ruleId === "refactor/magic-number");
    const res = await client.callTool({
      name: "propose_fix",
      arguments: { report_id: payload.report_id, finding_id: magic.id },
    });
    const patch = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    const applied = await client.callTool({
      name: "apply_fix",
      arguments: { patch_id: patch.patch_id, write: false },
    });
    const result = JSON.parse((applied.content as Array<{ text: string }>)[0]!.text);
    expect(result.wrote).toBe(false);
    expect(result.verification).toBeTruthy();
  });

  it("apply_fix：write=true 真实写入且保留验证结果", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-apply-"));
    fs.mkdirSync(path.join(tmp, "src"));
    const target = path.join(tmp, "src", "w.js");
    fs.writeFileSync(
      target,
      "function render() {\n  setTimeout(() => {}, 3600);\n}\n",
      "utf8",
    );
    // 写盘验证需要 typecheck 命令：没有配置时按 ADR-014 skipped≠通过会拒绝写盘
    fs.writeFileSync(
      path.join(tmp, ".reviewrc"),
      JSON.stringify({ verify: { typecheck: "node --check src/w.js" } }),
      "utf8",
    );
    const scan = await client.callTool({
      name: "scan_project",
      arguments: { path: tmp, no_baseline: true, limit: 50 },
    });
    const payload = JSON.parse((scan.content as Array<{ text: string }>)[0]!.text);
    const magic = payload.findings.find(
      (f: { ruleId: string }) => f.ruleId === "refactor/magic-number",
    );
    expect(magic).toBeTruthy();
    const res = await client.callTool({
      name: "propose_fix",
      arguments: { report_id: payload.report_id, finding_id: magic.id },
    });
    const patch = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    const applied = await client.callTool({
      name: "apply_fix",
      arguments: { patch_id: patch.patch_id, write: true },
    });
    const result = JSON.parse((applied.content as Array<{ text: string }>)[0]!.text);
    expect(result.wrote).toBe(true);
    const after = fs.readFileSync(target, "utf8");
    expect(after).toContain("SET_TIMEOUT");
  }, 60000);

  it("apply_fix：补丁基线被外部篡改时拒绝写入（TOCTOU）", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-toctou-"));
    fs.mkdirSync(path.join(tmp, "src"));
    const target = path.join(tmp, "src", "w.js");
    fs.writeFileSync(
      target,
      "export function render() {\n  setTimeout(() => {}, 3600);\n}\n",
      "utf8",
    );
    const scan = await client.callTool({
      name: "scan_project",
      arguments: { path: tmp, no_baseline: true, limit: 50 },
    });
    const payload = JSON.parse((scan.content as Array<{ text: string }>)[0]!.text);
    const magic = payload.findings.find(
      (f: { ruleId: string }) => f.ruleId === "refactor/magic-number",
    );
    const res = await client.callTool({
      name: "propose_fix",
      arguments: { report_id: payload.report_id, finding_id: magic.id },
    });
    const patch = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
    fs.writeFileSync(target, "export function render() { /* 外部修改 */ }\n", "utf8");
    const applied = await client.callTool({
      name: "apply_fix",
      arguments: { patch_id: patch.patch_id, write: true },
    });
    const result = JSON.parse((applied.content as Array<{ text: string }>)[0]!.text);
    expect(result.wrote).toBe(false);
    expect(result.rejected_reason).toContain("外部修改");
  }, 60000);

  it("rule_history / record_decision / get_metrics 可用", async () => {
    const d = await client.callTool({
      name: "record_decision",
      arguments: { path: fixture, rule_id: "refactor/magic-number", accepted: true },
    });
    const dj = JSON.parse((d.content as Array<{ text: string }>)[0]!.text);
    expect(dj.history.accepted).toBeGreaterThanOrEqual(1);

    const h = await client.callTool({ name: "rule_history", arguments: { path: fixture } });
    const hj = JSON.parse((h.content as Array<{ text: string }>)[0]!.text);
    expect(hj.rules).toBeTruthy();

    const m = await client.callTool({ name: "get_metrics", arguments: { path: fixture } });
    const mj = JSON.parse((m.content as Array<{ text: string }>)[0]!.text);
    expect(mj.snapshots.length).toBeGreaterThan(0);
  });
});
