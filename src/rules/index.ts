import type { Rule } from "../types/rules.js";
import { conventionViolation } from "./builtin/convention-violation.js";
import { layerViolation } from "./builtin/layer-violation.js";
import { magicNumber } from "./builtin/magic-number.js";
import { longFunction } from "./builtin/long-function.js";
import { duplicateCode } from "./builtin/duplicate-code.js";
import { anyAbuse } from "./builtin/any-abuse.js";
import { missingErrorHandling } from "./builtin/missing-error-handling.js";
import { deadExport } from "./builtin/dead-export.js";
import { missingTest } from "./builtin/missing-test.js";

export const RULES: Rule[] = [
  conventionViolation,
  layerViolation,
  missingErrorHandling,
  duplicateCode,
  deadExport,
  missingTest,
  longFunction,
  anyAbuse,
  magicNumber,
];

export {
  conventionViolation,
  layerViolation,
  magicNumber,
  longFunction,
  duplicateCode,
  anyAbuse,
  missingErrorHandling,
  deadExport,
  missingTest,
};
