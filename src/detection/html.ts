import type { Rule, SgNode } from '@ast-grep/napi';
import type { HtmlLang, HtmlLookups } from '../types.js';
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

// Opening tags of elements that are direct children of the document
const TOP_LEVEL_TAG: Rule = {
  ...OPENING_TAG,
  inside: {
    any: [
      { kind: 'element' },
      { kind: 'script_element' },
      { kind: 'style_element' },
    ],
    inside: { kind: 'document' },
  },
};

// Tags which are excluded per language. e.g. top-level tags in Vue
const EXCLUDED_TAGS: Record<HtmlLang, Rule | undefined> = {
  html: undefined,
  vue: TOP_LEVEL_TAG,
  svelte: {
    ...TOP_LEVEL_TAG,
    has: { kind: 'tag_name', regex: '^(script|style)$' },
  },
};

// In component languages, tag names are case-sensitive or have special chars
// e.g. `<Dialog>` in vue, `<svelte:head>` in svelte.
const NATIVE_TAG_NAME = /^[a-z][a-z0-9-]*$/;

export function createHtmlDetectors(
  lookups: HtmlLookups,
  lang: HtmlLang,
): Detector[] {
  const blockTag = EXCLUDED_TAGS[lang];
  const markupTag: Rule = blockTag
    ? { all: [OPENING_TAG, { not: blockTag }] }
    : OPENING_TAG;

  const normalise =
    lang === 'html'
      ? (node: SgNode): string => node.text().toLowerCase()
      : (node: SgNode): string => node.text();
  // Exclude non-native tag names in component languages
  const nativeName = (node: SgNode): string | undefined => {
    const name = normalise(node);
    return lang === 'html' || NATIVE_TAG_NAME.test(name) ? name : undefined;
  };

  return [
    // Matches elements
    {
      lang,
      rule: { kind: 'tag_name', inside: markupTag },
      visit: (node, emit) => {
        const name = nativeName(node);
        const featureId = name && lookups.elements.get(name);
        if (featureId) emit(featureId, rangeOf(node));
      },
    },
    // Matches attributes
    {
      lang,
      rule: {
        kind: 'attribute_name',
        inside: { kind: 'attribute', inside: markupTag },
      },
      visit: (node, emit) => {
        const tag = node.parent()?.parent();
        const tagName = tag?.find({ rule: { kind: 'tag_name' } });
        const name = tagName && nativeName(tagName);
        if (!name) return;

        const attribute = normalise(node);
        const featureId =
          lookups.elementAttributes.get(name)?.get(attribute) ??
          lookups.globalAttributes.get(attribute);
        if (featureId) emit(featureId, rangeOf(node));
      },
    },
  ];
}
