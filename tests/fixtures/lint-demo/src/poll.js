import { debugPrint } from "./legacy.js";

export function startPolling() {
  debugPrint("poll start");
  setTimeout(() => {}, 200);
}

export function restartPolling() {
  setTimeout(() => {}, 200);
}
