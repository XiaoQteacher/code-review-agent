import { execFileSync } from "node:child_process";

/**
 * Python 解释器探测（T-14/H2）：Windows 常见只有 py 启动器，linux/mac 可能只有 python3。
 * 探测结果缓存；全部不可用返回 null —— 调用方必须显式处理，不得静默降级成「空事实」。
 */
const CANDIDATES = ["python", "python3", "py"];

let cached: string | null | undefined;

export function pythonBin(): string | null {
  if (cached !== undefined) return cached;
  for (const cmd of CANDIDATES) {
    try {
      // 必须实际执行一小段代码：Windows 商店占位 python.exe 可能「--version 成功」但无法运行脚本。
      // 判定只看**退出码**：某些解释器会打印 banner/警告，比对输出内容会误判为不可用。
      execFileSync(cmd, ["-c", "print(1)"], {
        timeout: 10_000,
        windowsHide: true,
        stdio: "ignore",
      });
      cached = cmd;
      return cmd;
    } catch {
      /* 换下一个候选 */
    }
  }
  cached = null;
  return null;
}

/** 测试用：重置缓存 */
export function resetPythonBinForTest(): void {
  cached = undefined;
}
