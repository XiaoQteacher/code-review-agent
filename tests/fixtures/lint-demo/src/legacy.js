export function debugPrint(msg) {
  console.log(msg);
  return msg;
}

export function clamp(v) {
  if (v < 0) {
    return 0;
  }
  if (v > 100) {
    return 100;
  }
  return v;
}

export function unusedHelper(x) {
  return x + 1;
}
