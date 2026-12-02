import { Lang } from '@ast-grep/napi';
import { createCssDetectors } from './detection/css.js';
import type { Detector } from './detection/detector.js';
import { createJsDetectors } from './detection/javascript.js';
import { css, js, ruleFeatures } from './lookups.js';
import type { DetectorLang } from './types.js';

export type { Detector } from './detection/detector.js';
export type { DetectorLang } from './types.js';

export const detectors: Detector[] = [
  ...createJsDetectors(js, ruleFeatures),
  ...createCssDetectors(css, ruleFeatures),
];

export function detectorLang(lang: Lang): DetectorLang {
  return lang === Lang.Css ? 'css' : 'js';
}
