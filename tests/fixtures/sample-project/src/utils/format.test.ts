import { formatBytes } from "./format";

it("formats", () => {
  expect(formatBytes(2048)).toBe(2);
});
