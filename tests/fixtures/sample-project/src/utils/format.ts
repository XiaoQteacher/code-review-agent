const KB = 1024;
const maxSize = 2048;

export function formatBytes(size: number) {
  return size / KB;
}
