import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("构建产物一致性（T-17/H8）", () => {
  it("dist 存在时，其 Python 适配器必须与 src 完全一致", () => {
    const srcPy = path.join(root, "src/adapters/py_facts.py");
    const distPy = path.join(root, "dist/adapters/py_facts.py");
    if (!fs.existsSync(distPy)) return; // dist 被 gitignore，未构建时跳过
    expect(fs.readFileSync(distPy, "utf8")).toBe(fs.readFileSync(srcPy, "utf8"));
  });

  it("package.json 声明 prepack 自动构建（发布前重建 dist）", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.prepack).toContain("build");
  });
});
