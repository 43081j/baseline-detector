import { Lang, parse, type SgNode } from '@ast-grep/napi';
import { yearOf } from '../../statuses.js';
import type { Range } from '../../types.js';
import type { Detector, Emitter } from '../detector.js';

function propertyOf(declaration: SgNode): SgNode | undefined {
  const property = declaration.child(0);
  return property?.kind() === 'property_name' ? property : undefined;
}

function sameRange(node: SgNode, [start, end]: Range): boolean {
  const range = node.range();
  return range.start.index === start && range.end.index === end;
}

// Runs `detectors` over `node` and its descendants.
function detectFeaturesOfNode(
  node: SgNode,
  detectors: Detector[],
  emit: Emitter,
): void {
  for (const { rule, visit } of detectors) {
    if (node.matches({ rule })) visit(node, emit, null);
    for (const child of node.findAll({ rule })) {
      if (child.id() !== node.id()) visit(child, emit, null);
    }
  }
}

// The ids of features `detectors` find in the value of `declaration`.
function valueFeaturesOf(
  declaration: SgNode,
  property: SgNode,
  detectors: Detector[],
): Set<string> {
  const found = new Set<string>();
  detectFeaturesOfNode(declaration, detectors, (featureId, range) => {
    if (!sameRange(property, range)) found.add(featureId);
  });
  return found;
}

function isFallbackFor(featureId: string, fallback: Set<string>): boolean {
  const year = yearOf(featureId);
  for (const id of fallback) {
    const fallbackYear = yearOf(id);
    if (fallbackYear === null) return false;
    if (year !== null && fallbackYear > year) return false;
  }
  return true;
}

// True if an earlier declaration of the same property falls back for
// `featureId`, e.g. `height: 100vh; height: 100dvh;`
function isFallbackGuarded(
  node: SgNode,
  featureId: string,
  range: Range,
  detectors: Detector[],
): boolean {
  const declaration = node.is('declaration')
    ? node
    : node.ancestors().find((ancestor) => ancestor.is('declaration'));
  if (!declaration) return false;

  const property = propertyOf(declaration);
  if (!property || sameRange(property, range)) return false;

  const name = property.text().toLowerCase();
  return declaration.prevAll().some((sibling) => {
    if (!sibling.is('declaration')) return false;
    const siblingProperty = propertyOf(sibling);
    return (
      siblingProperty?.text().toLowerCase() === name &&
      isFallbackFor(
        featureId,
        valueFeaturesOf(sibling, siblingProperty, detectors),
      )
    );
  });
}

// The text between the first `(` and the final `)` of `node`.
function parenthesizedText(node: SgNode): string {
  const text = node.text();
  return text.slice(text.indexOf('(') + 1, -1);
}

// The queries of a `@supports` condition that must hold for its block to
// apply, i.e. those not under `not` or `or`.
function requiredQueries(condition: SgNode): SgNode[] {
  if (condition.is('feature_query') || condition.is('selector_query')) {
    return [condition];
  }
  if (condition.is('parenthesized_query')) {
    return condition.children().flatMap(requiredQueries);
  }
  if (
    condition.is('binary_query') &&
    condition.children().some((child) => child.is('and'))
  ) {
    return condition.children().flatMap(requiredQueries);
  }
  return [];
}

// The ids of features a `@supports` condition requires support for.
function supportedFeaturesOf(
  condition: SgNode,
  detectors: Detector[],
): Set<string> {
  const found = new Set<string>();
  for (const query of requiredQueries(condition)) {
    // Parse the query as a rule so the usual detectors find its features,
    // e.g. `(height: 1dvh)` as `:scope { height: 1dvh }`.
    const source = query.is('feature_query')
      ? `:scope{${parenthesizedText(query)}}`
      : `${parenthesizedText(query)}{}`;
    const root = parse(Lang.Css, source).root();
    const block = query.is('feature_query')
      ? root.find({ rule: { kind: 'declaration' } })
      : root.find({ rule: { kind: 'selectors' } });
    if (!block) continue;
    detectFeaturesOfNode(block, detectors, (featureId) => found.add(featureId));
  }
  return found;
}

// True if `node` is in an `@supports` block whose condition requires
// `featureId`, or is in the condition itself, which only queries features.
function isSupportsGuarded(
  node: SgNode,
  featureId: string,
  detectors: Detector[],
): boolean {
  let child = node;
  for (const ancestor of node.ancestors()) {
    if (ancestor.is('supports_statement')) {
      if (!child.is('block')) return true;
      const condition = ancestor.child(1);
      if (
        condition &&
        supportedFeaturesOf(condition, detectors).has(featureId)
      ) {
        return true;
      }
    }
    child = ancestor;
  }
  return false;
}

export function withGuards(detectors: Detector[]): Detector[] {
  const isGuarded = (node: SgNode, featureId: string, range: Range) =>
    isSupportsGuarded(node, featureId, detectors) ||
    isFallbackGuarded(node, featureId, range, detectors);

  return detectors.map((detector) => ({
    ...detector,
    visit: (node, emit, types) =>
      detector.visit(
        node,
        (featureId, range) => {
          if (!isGuarded(node, featureId, range)) emit(featureId, range);
        },
        types,
      ),
  }));
}
