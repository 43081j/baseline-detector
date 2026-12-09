import { Lang } from '@ast-grep/napi';
import { createCssDetectors } from './detection/css.js';
import type { Detector } from './detection/detector.js';
import { createHtmlDetectors } from './detection/html.js';
import { createJsDetectors } from './detection/javascript.js';
import { css, html, js, ruleFeatures } from './lookups.js';
import type { DetectorLang } from './types.js';

export type { Detector } from './detection/detector.js';
export type { DetectorLang } from './types.js';

export const detectors: Detector[] = [
  ...createJsDetectors(js, ruleFeatures),
  ...createCssDetectors(css, ruleFeatures),
  ...createHtmlDetectors(html, 'html'),
  ...createHtmlDetectors(html, 'vue'),
  ...createHtmlDetectors(html, 'svelte'),
];

export function detectorLang(lang: Lang): DetectorLang {
  if (lang === Lang.Css) return 'css';
  if (lang === Lang.Html) return 'html';
  return 'js';
}
