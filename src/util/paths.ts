import path from "node:path";

/** 统一使用 posix 相对路径，保证跨平台结果一致。 */
export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

export function relPosix(root: string, absolute: string): string {
  return toPosix(path.relative(root, absolute));
}

export function posixDir(rel: string): string {
  const i = rel.lastIndexOf("/");
  return i < 0 ? "" : rel.slice(0, i);
}

/**
 * 两个项目根是否指同一目录：
 * - Windows 文件系统大小写不敏感，D:\\Repo 与 d:\\repo 是同一个目录，必须判为相同；
 * - 其余平台按大小写敏感处理（路径大小写不同即为不同目录）。
 */
export function sameRoot(a: string, b: string): boolean {
  const norm = (p: string): string => {
    const resolved = path.resolve(p);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
}
