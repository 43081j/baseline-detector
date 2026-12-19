import type { DetectorLang, JsLookups } from '../types.js';
import { isGlobalBinding } from '../typescript.js';
import { createRuleDetectors, rangeOf, type Detector } from './detector.js';
import { featureOfMemberExpression } from './features.js';
import { isGuarded } from './guards/javascript.js';
import { JAVASCRIPT_RULES } from './javascript-rules.js';

export function createJsDetectors(
  lookups: JsLookups,
  ruleFeatures: [
    featureLang: DetectorLang,
    compatPath: string,
    featureId: string,
  ][],
): Detector[] {
  return [
    ...createRuleDetectors('js', JAVASCRIPT_RULES, ruleFeatures),
    // find all identifiers that are globals matching features
    {
      lang: 'js',
      rule: { kind: 'identifier' },
      visit: (node, emit, types) => {
        const nodeText = node.text();
        const globalId = lookups.globals.get(nodeText);
        // If we have types, also check Window's members since they are
        // global too.
        const featureId =
          globalId ??
          (types ? lookups.members.get('Window')?.get(nodeText) : undefined);
        if (
          featureId &&
          (!types || isGlobalBinding(types, node)) &&
          !isGuarded(node, lookups, types)
        ) {
          emit(featureId, rangeOf(node));
        }
      },
    },
    // find all member expressions that match features
    {
      lang: 'js',
      rule: { kind: 'member_expression' },
      visit: (node, emit, types) => {
        if (!types) return;
        const featureId = featureOfMemberExpression(node, lookups, types);
        if (!featureId || isGuarded(node, lookups, types)) return;
        const property = node.field('property');
        if (property) emit(featureId, rangeOf(property));
      },
    },
  ];
}
