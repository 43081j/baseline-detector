import type { Rule, SgNode } from '@ast-grep/napi';
import type { TypeContext } from '../typescript.js';
import type { DetectorLang, Range } from '../types.js';

export type Emitter = (featureId: string, range: Range) => void;

export interface Detector {
  lang: DetectorLang;
  rule: Rule;
  visit(node: SgNode, emit: Emitter, types: TypeContext | null): void;
}

export function rangeOf(node: SgNode): Range {
  const r = node.range();
  return [r.start.index, r.end.index];
}

export function createRuleDetectors(
  lang: DetectorLang,
  rules: Map<string, Rule>,
  ruleFeatures: [
    featureLang: DetectorLang,
    compatPath: string,
    featureId: string,
  ][],
): Detector[] {
  const detectors: Detector[] = [];
  for (const [featureLang, compatPath, featureId] of ruleFeatures) {
    const rule = featureLang === lang ? rules.get(compatPath) : undefined;
    if (rule) {
      detectors.push({
        lang,
        rule,
        visit: (node, emit) => emit(featureId, rangeOf(node)),
      });
    }
  }
  return detectors;
}
