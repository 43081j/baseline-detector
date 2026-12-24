import type { SgNode, SgRoot, NapiConfig, Rule } from '@ast-grep/napi';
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
    // the operand of `typeof`, i.e. the global accessed directly
    {
      kind: 'identifier',
      pattern: '$GLOBALTARGET',
      inside: { kind: 'unary_expression', pattern: 'typeof $_' },
    },
  ],
};

const isGuardRule = (name: string): NapiConfig => ({
  rule: guardRule,
  constraints: {
    GLOBALTARGET: { regex: `^${name}$` },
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
  },
});

/**
 * Applies the negations between `node` and `root` to `state`, or returns
 * undefined if something in between prevents it.
 */
function applyNegations(
  node: SgNode,
  root: SgNode,
  state = true,
): boolean | undefined {
  if (node.id() === root.id()) return state;
  let child = node;
  for (const ancestor of node.ancestors()) {
    if (ancestor.is('unary_expression')) {
      if (ancestor.field('operator')?.text() !== '!') return undefined;
      state = !state;
    } else if (ancestor.is('binary_expression')) {
      // `a && b` truthy means both are truthy, `a || b` falsy means both are falsy
      const operator = ancestor.field('operator')?.text();
      if (operator !== (state ? '&&' : '||')) return undefined;
    } else if (ancestor.is('member_expression')) {
      // `guard.x` being truthy implies `guard` is truthy
      if (!state || ancestor.field('object')?.id() !== child.id()) {
        return undefined;
      }
    } else if (!ancestor.is('parenthesized_expression')) {
      return undefined;
    }
    if (ancestor.id() === root.id()) return state;
    child = ancestor;
  }
  return undefined;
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

/** Matches a string or a template string without substitutions. */
const stringLiteral: NapiConfig = {
  rule: {
    any: [{ kind: 'string' }, { kind: 'template_string' }],
    not: { has: { kind: 'template_substitution' } },
  },
};

/**
 * Returns the node that checks `node` exists and the state it must have,
 * e.g. `typeof str.endsWith === 'function'` must be true and
 * `typeof str.endsWith === 'undefined'` must be false.
 */
function existenceCheckOf(
  node: SgNode,
): { check: SgNode; state: boolean } | undefined {
  const unary = typeofExpressionOf(node);
  if (!unary) return { check: node, state: true };
  const comparison = unary.parent();
  if (!comparison?.is('binary_expression')) return undefined;
  const operator = comparison.field('operator')?.text();
  const left = comparison.field('left');
  const typeofOnLeft = left?.id() === unary.id();
  const other = typeofOnLeft ? comparison.field('right') : left;
  if (!other?.matches(stringLiteral)) return undefined;
  const type = other.find({ rule: { kind: 'string_fragment' } })?.text();
  // `typeof X < 'u'`
  if (operator === '<' || operator === '>') {
    if (type !== 'u') return undefined;
    return { check: comparison, state: (operator === '<') === typeofOnLeft };
  }
  const equal = operator === '===' || operator === '==';
  if (!equal && operator !== '!==' && operator !== '!=') return undefined;
  if (type === 'function') return { check: comparison, state: equal };
  if (type === 'undefined') return { check: comparison, state: !equal };
  return undefined;
}

/** True if `condition` having `state` implies `guard` exists. */
function impliesExistence(
  guard: SgNode,
  condition: SgNode,
  state: boolean,
): boolean {
  const existence = existenceCheckOf(guard);
  return (
    existence !== undefined &&
    applyNegations(existence.check, condition, existence.state) === state
  );
}

const exitStatement: Rule = {
  any: [
    { kind: 'return_statement' },
    { kind: 'throw_statement' },
    { kind: 'break_statement' },
    { kind: 'continue_statement' },
  ],
};

/**
 * Matches `if (cond) return;` or `if (cond) { ...; return; }` with no `else`,
 * i.e. statements after it only run when `cond` is falsy.
 */
const earlyExitRule: Rule = {
  kind: 'if_statement',
  not: { has: { field: 'alternative', kind: 'else_clause' } },
  has: {
    field: 'consequence',
    any: [
      exitStatement,
      {
        kind: 'statement_block',
        // the last statement (ignoring comments) exits
        has: {
          ...exitStatement,
          nthChild: {
            position: 1,
            reverse: true,
            ofRule: { not: { kind: 'comment' } },
          },
        },
      },
    ],
  },
};

interface EarlyExit {
  /** End offset of the `if` statement */
  end: number;
  condition: SgNode;
}

const earlyExitCache = new WeakMap<SgRoot, Map<number, EarlyExit[]>>();

/**
 * Returns the early exits in the file containing `node`, keyed by the id of
 * the block containing them.
 */
function earlyExitsOf(node: SgNode): Map<number, EarlyExit[]> {
  const root = node.getRoot();
  let exits = earlyExitCache.get(root);
  if (exits) return exits;
  exits = new Map();
  for (const statement of root.root().findAll({ rule: earlyExitRule })) {
    const block = statement.parent();
    const condition = statement.field('condition');
    if (!block || !condition) continue;
    const exit = { end: statement.range().end.index, condition };
    const blockExits = exits.get(block.id());
    if (blockExits) blockExits.push(exit);
    else exits.set(block.id(), [exit]);
  }
  earlyExitCache.set(root, exits);
  return exits;
}

/**
 * True if `node` only runs when a condition has a state that passes
 * `isGuard`.
 */
function isGuardedBy(
  node: SgNode,
  isGuard: (condition: SgNode, state: boolean) => boolean,
): boolean {
  const earlyExits = earlyExitsOf(node);
  let child = node;
  for (const ancestor of node.ancestors()) {
    // if (guard) { node }
    if (
      ancestor.is('if_statement') &&
      ancestor.field('consequence')?.id() === child.id()
    ) {
      const condition = ancestor.field('condition');
      if (condition && isGuard(condition, true)) return true;
    }
    // `guard && node`
    if (
      ancestor.is('binary_expression') &&
      ancestor.field('operator')?.text() === '&&' &&
      ancestor.field('right')?.id() === child.id()
    ) {
      const left = ancestor.field('left');
      if (left && isGuard(left, true)) return true;
    }
    // if (!guard) return; node
    const blockExits = earlyExits.get(ancestor.id());
    if (blockExits) {
      const start = child.range().start.index;
      for (const { end, condition } of blockExits) {
        if (end <= start && isGuard(condition, false)) return true;
      }
    }
    child = ancestor;
  }
  return false;
}

/** True if `node` is itself checked, e.g. `if (!str.endsWith)` or `a && str.endsWith`. */
function isGuardCheck(node: SgNode): boolean {
  let child = node;
  for (const ancestor of node.ancestors()) {
    // `node.x` being checked does not check `node`
    if (ancestor.is('member_expression')) return false;
    if (
      (ancestor.is('if_statement') &&
        ancestor.field('condition')?.id() === child.id()) ||
      (ancestor.is('binary_expression') &&
        ancestor.field('operator')?.text() === '&&')
    ) {
      return applyNegations(node, child) !== undefined;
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
    // `typeof fetch` is a guard check
    if (typeofExpressionOf(node)) return true;
    const rule = isGuardRule(node.text());
    // if the condition checks a guard for this name, it is guarded
    return isGuardedBy(node, (condition, state) =>
      condition
        .findAll(rule)
        .some((guard) => impliesExistence(guard, condition, state)),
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
    // e.g. `if (!str.endsWith) return; str.endsWith()`
    return isGuardedBy(node, (condition, state) =>
      condition
        .findAll({ rule: { kind: 'member_expression' } })
        .some(
          (guard) =>
            impliesExistence(guard, condition, state) &&
            featureOfMemberExpression(guard, lookups, types) === featureId,
        ),
    );
  }
  return false;
}
