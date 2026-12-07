import type { DetectorLang, JsLookups } from '../types.js';
import { isGlobalBinding, nodeAt, typeNames } from '../typescript.js';
import { createRuleDetectors, rangeOf, type Detector } from './detector.js';
import { isGuarded } from './guards/javascript.js';
import { JAVASCRIPT_RULES } from './javascript-rules.js';

export function createJsDetectors(
  { globals, members, statics }: JsLookups,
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
        const featureId = globals.get(nodeText);
        if (
          featureId &&
          (!types || isGlobalBinding(types, node)) &&
          !isGuarded(node, nodeText)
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
        const property = node.field('property');
        if (!property) return;

        const parent = nodeAt(
          types.sourceFile,
          property.range().start.index,
        ).parent;
        if (!parent || !types.ts.isPropertyAccessExpression(parent)) return;

        const { checker } = types;
        const type = checker.getTypeAtLocation(parent.expression);
        // We have to check if the type is from the prototype or not since
        // the lookup distinguishes them.
        const prototypeSymbol = type.getProperty('prototype');
        const prototype =
          prototypeSymbol &&
          !(
            checker.getTypeOfSymbol(prototypeSymbol).flags &
            types.ts.TypeFlags.Any
          )
            ? prototypeSymbol
            : undefined;
        const lookup = prototype ? statics : members;
        const receiver = prototype ? checker.getTypeOfSymbol(prototype) : type;
        const member = property.text();
        for (const name of typeNames(checker, receiver)) {
          const featureId = lookup.get(name)?.get(member);
          if (featureId) {
            emit(featureId, rangeOf(property));
            return;
          }
        }
        // Anything callable inherits from `Function.prototype`, so check
        // `Function` explicitly
        if (
          type.getCallSignatures().length ||
          type.getConstructSignatures().length
        ) {
          const featureId = members.get('Function')?.get(member);
          if (featureId) emit(featureId, rangeOf(property));
        }
      },
    },
  ];
}
