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
