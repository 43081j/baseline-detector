import type { SgNode } from '@ast-grep/napi';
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

// The ids of features `detectors` find in the value of `declaration`.
function valueFeaturesOf(
  declaration: SgNode,
  property: SgNode,
  detectors: Detector[],
): Set<string> {
  const found = new Set<string>();
  const emit: Emitter = (featureId, range) => {
    if (!sameRange(property, range)) found.add(featureId);
  };
  for (const { rule, visit } of detectors) {
    if (declaration.matches({ rule })) visit(declaration, emit, null);
    for (const node of declaration.findAll({ rule })) {
      if (node.id() !== declaration.id()) visit(node, emit, null);
    }
  }
  return found;
}

export function withFallbackGuards(detectors: Detector[]): Detector[] {
  const isFallbackFor = (featureId: string, fallback: Set<string>): boolean => {
    const year = yearOf(featureId);
    for (const id of fallback) {
      const fallbackYear = yearOf(id);
      if (fallbackYear === null) return false;
      if (year !== null && fallbackYear > year) return false;
    }
    return true;
  };

  const isGuarded = (
    node: SgNode,
    featureId: string,
    range: Range,
  ): boolean => {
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
  };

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
