// fixture 自带的最小测试环境声明，让 typecheck 能独立通过
declare function it(name: string, fn: () => void): void;
declare function expect(actual: unknown): { toBe(expected: unknown): void };
