import type { Rule } from '@ast-grep/napi';
import type { HtmlLookups } from '../types.js';
import { rangeOf, type Detector } from './detector.js';

export function createHtmlLookups(): HtmlLookups {
  return {
    elements: new Map(),
    elementAttributes: new Map(),
    globalAttributes: new Map(),
  };
}

const OPENING_TAG: Rule = {
  any: [{ kind: 'start_tag' }, { kind: 'self_closing_tag' }],
};

// Matches top-level script/template/style tags that are direct children
// of the document. Since those are considered "component blocks" (vue etc)
const COMPONENT_BLOCK_TAG: Rule = {
  ...OPENING_TAG,
  has: { kind: 'tag_name', regex: '(?i)^(template|script|style)$' },
  inside: {
    any: [
      { kind: 'element' },
      { kind: 'script_element' },
      { kind: 'style_element' },
    ],
    inside: { kind: 'document' },
  },
};

export function createHtmlDetectors(lookups: HtmlLookups): Detector[] {
  return [
    // Matches elements
    {
      lang: 'html',
      rule: {
        kind: 'tag_name',
        inside: { all: [OPENING_TAG, { not: COMPONENT_BLOCK_TAG }] },
      },
      visit: (node, emit) => {
        const featureId = lookups.elements.get(node.text().toLowerCase());
        if (featureId) emit(featureId, rangeOf(node));
      },
    },
    // Matches attributes
    {
      lang: 'html',
      rule: {
        kind: 'attribute_name',
        inside: {
          kind: 'attribute',
          inside: { all: [OPENING_TAG, { not: COMPONENT_BLOCK_TAG }] },
        },
      },
      visit: (node, emit) => {
        const attribute = node.text().toLowerCase();
        const tag = node.parent()?.parent();
        const tagName = tag?.find({ rule: { kind: 'tag_name' } });

        let featureId: string | undefined;
        if (tagName) {
          const attributes = lookups.elementAttributes.get(
            tagName.text().toLowerCase(),
          );
          featureId = attributes?.get(attribute);
        }
        if (!featureId) {
          featureId = lookups.globalAttributes.get(attribute);
        }
        if (featureId) emit(featureId, rangeOf(node));
      },
    },
  ];
}
