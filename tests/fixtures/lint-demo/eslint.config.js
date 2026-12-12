// 对照组演示：启用两条 ESLint 规则，覆盖我们规则体系里的两类问题
export default [
  {
    rules: {
      "no-magic-numbers": "error",
      'no-restricted-syntax': [
        "error",
        {
          selector: 'CallExpression[callee.object.name="console"]',
          message: "禁止 console 调试输出",
        },
      ],
    },
  },
];
