import type { SgNode, NapiConfig, Rule } from '@ast-grep/napi';
import type { JsLookups } from '../../types.js';
import type { TypeContext } from '../../typescript.js';
import { featureOfMemberExpression } from '../features.js';

const GLOBAL_OBJECTS = '^(globalThis|window|self)$';

const guardRule: Rule = {
  any: [
    { pattern: '$TARGET.$NAME' },
    { pattern: '$TARGET?.$NAME' },
    { pattern: '$NAME in $TARGET' },
    { pattern: 'Object.hasOwn($TARGET, $NAME)' },
    { pattern: 'Object.prototype.hasOwnProperty.apply($TARGET, [$NAME])' },
    { pattern: 'Object.prototype.hasOwnProperty.call($TARGET, $NAME)' },
    { pattern: 'typeof $TARGET.$NAME === $TYPEOF_EQ' },
    { pattern: 'typeof $TARGET.$NAME !== $TYPEOF_NE' },
  ],
};

const isGuardRule = (name: string): NapiConfig => ({
  rule: guardRule,
  constraints: {
    TARGET: { kind: 'identifier', regex: GLOBAL_OBJECTS },
    NAME: {
      any: [
        { kind: 'property_identifier', regex: `^${name}$` },
        {
          kind: 'string',
          has: { kind: 'string_fragment', regex: `^${name}$` },
        },
      ],
    },
    TYPEOF_EQ: {
      kind: 'string',
      has: { kind: 'string_fragment', regex: '^function$' },
    },
    TYPEOF_NE: {
      kind: 'string',
      has: { kind: 'string_fragment', regex: '^undefined$' },
    },
  },
});

// True if `node`'s truthiness carries up to `root` unchanged
function isTruthyCheck(node: SgNode, root: SgNode): boolean {
  // The node itself is the condition, so it is truthy
  if (node.id() === root.id()) return true;
  let child = node;
  for (const ancestor of node.ancestors()) {
    const passesThrough =
      ancestor.is('parenthesized_expression') ||
      (ancestor.is('binary_expression') &&
        ancestor.field('operator')?.text() === '&&') ||
      // `guard.x` being truthy implies `guard` is truthy
      (ancestor.is('member_expression') &&
        ancestor.field('object')?.id() === child.id());
    if (!passesThrough) return false;
    if (ancestor.id() === root.id()) return true;
    child = ancestor;
  }
  return false;
}

/** Returns the `typeof` expression if `node` is its operand, e.g. `typeof str.endsWith`. */
function typeofExpressionOf(node: SgNode): SgNode | undefined {
  const parent = node.parent();
  if (
    parent?.is('unary_expression') &&
    parent.field('operator')?.text() === 'typeof' &&
    parent.field('argument')?.id() === node.id()
  ) {
    return parent;
  }
  return undefined;
}

/**
 * If `node` is the operand of a typeof existence check, returns the
 * comparison, e.g. `typeof str.endsWith === 'function'` or
 * `typeof str.endsWith !== 'undefined'`.
 */
function existenceComparisonOf(node: SgNode): SgNode | undefined {
  const unary = typeofExpressionOf(node);
  const comparison = unary?.parent();
  if (!unary || !comparison?.is('binary_expression')) return undefined;
  const operator = comparison.field('operator')?.text();
  const expected =
    operator === '===' || operator === '=='
      ? 'function'
      : operator === '!==' || operator === '!='
        ? 'undefined'
        : undefined;
  if (!expected) return undefined;
  const left = comparison.field('left');
  const other = left?.id() === unary.id() ? comparison.field('right') : left;
  if (!other?.is('string')) return undefined;
  const fragment = other.find({ rule: { kind: 'string_fragment' } });
  return fragment?.text() === expected ? comparison : undefined;
}

/** True if `node` is in a branch that only runs when a condition passes `isGuard`. */
function isGuardedBy(
  node: SgNode,
  isGuard: (condition: SgNode) => boolean,
): boolean {
  let child = node;
  for (const ancestor of node.ancestors()) {
    // if (guard) { node }
    if (
      ancestor.is('if_statement') &&
      ancestor.field('consequence')?.id() === child.id()
    ) {
      const condition = ancestor.field('condition');
      if (condition && isGuard(condition)) return true;
    }
    // `guard && node`
    if (
      ancestor.is('binary_expression') &&
      ancestor.field('operator')?.text() === '&&' &&
      ancestor.field('right')?.id() === child.id()
    ) {
      const left = ancestor.field('left');
      if (left && isGuard(left)) return true;
    }
    child = ancestor;
  }
  return false;
}

/** True if `node` is itself truthy-checked, e.g. `if (str.endsWith)` or `a && str.endsWith`. */
function isGuardCheck(node: SgNode): boolean {
  let child = node;
  for (const ancestor of node.ancestors()) {
    if (
      (ancestor.is('if_statement') &&
        ancestor.field('condition')?.id() === child.id()) ||
      (ancestor.is('binary_expression') &&
        ancestor.field('operator')?.text() === '&&')
    ) {
      return isTruthyCheck(node, child);
    }
    child = ancestor;
  }
  return false;
}

function hasOptionalChain(node: SgNode): boolean {
  return node
    .children()
    .some(
      (child) => child.kind() === '?.' || child.kind() === 'optional_chain',
    );
}

/**
 * True if `node` is followed by `?.`, e.g. `str.endsWith?.()` or
 * `navigator.clipboard?.writeText`.
 */
function isOptionalReceiver(node: SgNode): boolean {
  const parent = node.parent();
  if (!parent) return false;
  const receiver = parent.is('call_expression')
    ? parent.field('function')
    : parent.is('member_expression') || parent.is('subscript_expression')
      ? parent.field('object')
      : undefined;
  return receiver?.id() === node.id() && hasOptionalChain(parent);
}

export function isGuarded(
  node: SgNode,
  lookups: JsLookups,
  types: TypeContext | null,
): boolean {
  // e.g. `if ('fetch' in globalThis) { fetch() }`
  if (node.is('identifier')) {
    const rule = isGuardRule(node.text());
    // if the condition truthy-checks a guard for this name, it is guarded
    return isGuardedBy(node, (condition) =>
      condition.findAll(rule).some((guard) => isTruthyCheck(guard, condition)),
    );
  }
  // e.g. `if (String.prototype.endsWith) { str.endsWith() }`
  if (node.is('member_expression') && types) {
    // str.endsWith?.() is an optional receiver
    // if (str.endsWith) is a guard check
    // typeof str.endsWith is a guard check
    if (
      isOptionalReceiver(node) ||
      isGuardCheck(node) ||
      typeofExpressionOf(node)
    ) {
      return true;
    }
    const featureId = featureOfMemberExpression(node, lookups, types);
    if (!featureId) return false;
    // e.g. `navigator.clipboard?.writeText()`: the receiver's check covers
    // this member when both belong to the same feature
    const object = node.field('object');
    if (
      object?.is('member_expression') &&
      hasOptionalChain(node) &&
      featureOfMemberExpression(object, lookups, types) === featureId
    ) {
      return true;
    }
    // otherwise, check if the node is guarded by a check of the same feature
    // e.g. `if (String.prototype.endsWith) { str.endsWith() }`
    // e.g. `if (typeof str.endsWith === 'function') { str.endsWith() }`
    return isGuardedBy(node, (condition) =>
      condition
        .findAll({ rule: { kind: 'member_expression' } })
        .some(
          (guard) =>
            isTruthyCheck(existenceComparisonOf(guard) ?? guard, condition) &&
            featureOfMemberExpression(guard, lookups, types) === featureId,
        ),
    );
  }
  return false;
}
