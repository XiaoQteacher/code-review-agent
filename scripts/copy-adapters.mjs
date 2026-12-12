// 把 Python 适配脚本复制进 dist —— tsc 只编译 .ts，.py 不会自动带上。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(here, "..", "src", "adapters");
const distDir = path.join(here, "..", "dist", "adapters");

fs.mkdirSync(distDir, { recursive: true });
for (const name of ["py_facts.py", "py_surface.py"]) {
  fs.copyFileSync(path.join(srcDir, name), path.join(distDir, name));
  console.log(`copied ${name} -> dist/adapters/`);
}
