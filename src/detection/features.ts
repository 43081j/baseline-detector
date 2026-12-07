import type { SgNode } from '@ast-grep/napi';
import type { JsLookups } from '../types.js';
import { nodeAt, typeNames, type TypeContext } from '../typescript.js';

// Resolves the feature a member expression accesses, if any
export function featureOfMemberExpression(
  node: SgNode,
  lookups: JsLookups,
  types: TypeContext,
): string | undefined {
  const { members, statics } = lookups;
  const property = node.field('property');
  if (!property) return undefined;

  const parent = nodeAt(types.sourceFile, property.range().start.index).parent;
  if (!parent || !types.ts.isPropertyAccessExpression(parent)) return undefined;

  const { checker } = types;
  const type = checker.getTypeAtLocation(parent.expression);
  // We have to check if the type is from the prototype or not since
  // the lookup distinguishes them.
  const prototypeSymbol = type.getProperty('prototype');
  const prototype =
    prototypeSymbol &&
    !(checker.getTypeOfSymbol(prototypeSymbol).flags & types.ts.TypeFlags.Any)
      ? prototypeSymbol
      : undefined;
  const lookup = prototype ? statics : members;
  const receiver = prototype ? checker.getTypeOfSymbol(prototype) : type;
  const member = property.text();
  for (const name of typeNames(checker, receiver)) {
    const featureId = lookup.get(name)?.get(member);
    if (featureId) return featureId;
  }
  // Anything callable inherits from `Function.prototype`, so check
  // `Function` explicitly
  if (type.getCallSignatures().length || type.getConstructSignatures().length) {
    return members.get('Function')?.get(member);
  }
  return undefined;
}
