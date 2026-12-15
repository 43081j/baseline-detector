import { writeFile } from 'node:fs/promises';
import { features } from 'web-features';
import { createCssLookups } from '../detection/css.js';
import { CSS_RULES } from '../detection/css-rules.js';
import { createHtmlLookups } from '../detection/html.js';
import type {
  CssLookups,
  DetectorLang,
  HtmlLookups,
  JsLookups,
} from '../types.js';
import { JAVASCRIPT_RULES } from '../detection/javascript-rules.js';
import {
  TSCONFIG_TARGET_ALIASES,
  TSCONFIG_TARGETS,
} from './tsconfig-targets.js';
import type { BaselineStatus } from '../types.ts';

const OUTPUT = new URL('../../src/lookups.ts', import.meta.url);

// Must match the node version used by the `lookups` job in
// `.github/workflows/main.yml`, since the lookups depend on which globals
// the running node version exposes.
const REQUIRED_NODE_VERSION = '26.14.0';

if (process.versions.node !== REQUIRED_NODE_VERSION) {
  throw new Error(
    `generate-lookups must be run with node ${REQUIRED_NODE_VERSION} ` +
      `(current: ${process.versions.node})`,
  );
}

// Groups in `css.types.<group>.<name>` paths where each `<name>` is a CSS
// function, e.g. `color-mix` in `css.types.color.color-mix`.
const CSS_FUNCTION_GROUPS = new Set([
  'basic-shape',
  'color',
  'easing-function',
  'filter-function',
  'gradient',
  'image',
  'transform-function',
]);

// Groups in `css.types.<group>.<name>` paths where each `<name>` is a unit,
// e.g. `rem` in `css.types.length.rem`.
const CSS_UNIT_GROUPS = new Set(['angle', 'length', 'resolution']);

// `css.types.<name>` paths which are value types rather than functions, but
// share their name with a function belonging to a different feature.
const CSS_NON_FUNCTION_TYPES = new Set(['shape', 'url']);

// Compat keys which are real CSS identifiers, as opposed to descriptive
// subfeature keys such as `multicol_context`.
const CSS_IDENT = /^-?[a-zA-Z][a-zA-Z0-9-]*$/;

// Compat keys which are real HTML element or attribute names, as opposed to
// descriptive subfeature keys such as `type_color` or `implicit_noopener`.
const HTML_NAME = /^[a-z][a-z0-9-]*$/;

const upsertMap = <TKey, TValue>(
  map: Map<TKey, TValue>,
  key: TKey,
  defaultValue: TValue,
): TValue => {
  let existing = map.get(key);
  if (!existing) {
    existing = defaultValue;
    map.set(key, existing);
  }
  return existing;
};

const STATIC_SUFFIX = '_static';
const STATIC_MEMBER = 1;
const INSTANCE_MEMBER = 2;
const BOTH_MEMBER = 3;

function isStaticOrInstanceMember(type: string, member: string): number {
  // `TypedArray` is the abstract `%TypedArray%`, which isn't a global
  const value: unknown =
    type === 'TypedArray'
      ? Object.getPrototypeOf(Int8Array)
      : Reflect.get(globalThis, type);
  if (typeof value === 'object' && value !== null) {
    return INSTANCE_MEMBER;
  }
  if (typeof value !== 'function') {
    return BOTH_MEMBER;
  }

  const prototype: unknown = value.prototype;
  let kind = Object.hasOwn(value, member) ? STATIC_MEMBER : 0;
  // `Function.prototype` is itself a function
  if (
    ((typeof prototype === 'object' && prototype !== null) ||
      typeof prototype === 'function') &&
    member in prototype
  ) {
    kind |= INSTANCE_MEMBER;
  }
  return kind || BOTH_MEMBER;
}

function addJsMember(
  map: Map<string, Map<string, string>>,
  type: string,
  member: string,
  featureId: string,
): void {
  upsertMap(upsertMap(map, type, new Map<string, string>()), member, featureId);
}

function addJsCompat(
  lookups: JsLookups,
  leaf: string[],
  featureId: string,
  builtin: boolean,
): void {
  const [type, member, extra] = leaf;
  if (type && !member) {
    upsertMap(lookups.globals, type, featureId);
    return;
  }
  if (!type || !member || extra) return;

  // API statics are suffixed, e.g. `AbortSignal.any_static`
  if (member.endsWith(STATIC_SUFFIX)) {
    const name = member.slice(0, -STATIC_SUFFIX.length);
    addJsMember(lookups.statics, type, name, featureId);
    return;
  }
  if (!builtin) {
    addJsMember(lookups.members, type, member, featureId);
    return;
  }

  const memberType = isStaticOrInstanceMember(type, member);

  if (memberType & STATIC_MEMBER) {
    addJsMember(lookups.statics, type, member, featureId);
  }
  if (memberType & INSTANCE_MEMBER) {
    addJsMember(lookups.members, type, member, featureId);
  }
}

function addCssCompat(
  lookups: CssLookups,
  path: string[],
  featureId: string,
): void {
  // CSS identifiers are ASCII case-insensitive, so lookups are keyed in lower
  // case, e.g. `currentColor` is stored as `currentcolor`.
  const [category, name, subfeature, extra] = path.map((segment) =>
    segment.toLowerCase(),
  );
  if (!name || extra) return;
  if (subfeature !== undefined && !CSS_IDENT.test(subfeature)) return;

  switch (category) {
    case 'properties':
      if (subfeature) {
        const keywords = upsertMap(
          lookups.propertyKeywords,
          name,
          new Map<string, string>(),
        );
        upsertMap(keywords, subfeature, featureId);
      } else {
        upsertMap(lookups.properties, name, featureId);
      }
      break;
    case 'selectors':
      if (!subfeature) upsertMap(lookups.selectors, name, featureId);
      break;
    case 'at-rules':
      if (subfeature) {
        const descriptors = upsertMap(
          lookups.atRuleDescriptors,
          name,
          new Map<string, string>(),
        );
        upsertMap(descriptors, subfeature, featureId);
      } else {
        upsertMap(lookups.atRules, name, featureId);
      }
      break;
    case 'types':
      if (!subfeature) {
        if (
          !CSS_FUNCTION_GROUPS.has(name) &&
          !CSS_NON_FUNCTION_TYPES.has(name)
        ) {
          upsertMap(lookups.functions, name, featureId);
        }
      } else if (name === 'global_keywords') {
        upsertMap(lookups.globalKeywords, subfeature, featureId);
      } else if (CSS_FUNCTION_GROUPS.has(name)) {
        upsertMap(lookups.functions, subfeature, featureId);
      } else if (CSS_UNIT_GROUPS.has(name)) {
        upsertMap(lookups.units, subfeature, featureId);
      }
      break;
  }
}

function addHtmlCompat(
  lookups: HtmlLookups,
  path: string[],
  featureId: string,
): void {
  const [category, name, subfeature, extra] = path;
  if (!name || extra || !HTML_NAME.test(name)) return;
  if (subfeature !== undefined && !HTML_NAME.test(subfeature)) return;

  switch (category) {
    case 'elements':
      if (subfeature) {
        const attributes = upsertMap(
          lookups.elementAttributes,
          name,
          new Map<string, string>(),
        );
        upsertMap(attributes, subfeature, featureId);
      } else {
        upsertMap(lookups.elements, name, featureId);
      }
      break;
    case 'global_attributes':
      if (!subfeature) upsertMap(lookups.globalAttributes, name, featureId);
      break;
  }
}

interface Lookups {
  js: JsLookups;
  css: CssLookups;
  html: HtmlLookups;
  // [lang, compat path, feature id] for compat paths with a hand-written rule
  ruleFeatures: [DetectorLang, string, string][];
  // feature id -> [baseline status, baseline low year]
  statuses: Map<string, [BaselineStatus, number | null]>;
  // tsconfig target -> [baseline status, baseline low year, feature ids which
  // set the status]
  tsconfigTargets: Map<string, [BaselineStatus, number | null, string[]]>;
}

// Folds the status of one compat path into a tsconfig target's entry. Limited
// is sticky and clears the year, otherwise the year is the newest seen. The
// reasons are the features at the resulting status, collected in place.
function foldTSConfigTarget(
  [status, year, reasons]: [BaselineStatus, number | null, string[]],
  compat: { baseline: boolean | 'high' | 'low'; baseline_low_date?: string },
  featureId: string,
): [BaselineStatus, number | null, string[]] {
  const compatStatus: BaselineStatus =
    compat.baseline === 'high' || compat.baseline === 'low'
      ? compat.baseline
      : false;
  if (status === false && compatStatus !== false) {
    return [status, year, reasons];
  }
  if (compatStatus === false || compatStatus === 'low') {
    // Reasons are only ever non-empty at low, so only low -> limited clears
    if (status === 'low' && compatStatus === false) reasons.length = 0;
    if (!reasons.includes(featureId)) reasons.push(featureId);
  }
  if (compatStatus === false) return [false, null, reasons];
  const compatYear = Number(compat.baseline_low_date?.slice(0, 4));
  return [
    compatStatus === 'low' ? 'low' : status,
    year === null || compatYear > year ? compatYear : year,
    reasons,
  ];
}

function buildLookups(): Lookups {
  const lookups: Lookups = {
    js: { globals: new Map(), members: new Map(), statics: new Map() },
    css: createCssLookups(),
    html: createHtmlLookups(),
    ruleFeatures: [],
    statuses: new Map(),
    tsconfigTargets: new Map(
      TSCONFIG_TARGETS.map(
        ([target]): [string, [BaselineStatus, null, string[]]] => [
          target,
          ['high', null, []],
        ],
      ),
    ),
  };
  // `javascript.*` compat path -> index of the tsconfig target which keeps it,
  // removed once seen
  const tsconfigTargetIndex = new Map(
    TSCONFIG_TARGETS.flatMap(([, compatPaths], index) =>
      compatPaths.map((compatPath): [string, number] => [
        `javascript.${compatPath}`,
        index,
      ]),
    ),
  );

  for (const [featureId, feature] of Object.entries(features)) {
    if (feature.kind !== 'feature') continue;

    const { baseline, baseline_low_date } = feature.status;
    const year =
      baseline !== false && baseline_low_date
        ? Number(baseline_low_date.slice(0, 4))
        : null;
    lookups.statuses.set(featureId, [baseline as BaselineStatus, year]);

    if (!feature.compat_features) continue;

    for (const compatPath of feature.compat_features) {
      const targetIndex = tsconfigTargetIndex.get(compatPath);
      if (targetIndex !== undefined) {
        tsconfigTargetIndex.delete(compatPath);
        const compat =
          feature.status.by_compat_key?.[compatPath] ?? feature.status;
        // Output for a target can contain the syntax of every older one
        for (const [target] of TSCONFIG_TARGETS.slice(targetIndex)) {
          const entry = lookups.tsconfigTargets.get(target);
          if (entry) {
            lookups.tsconfigTargets.set(
              target,
              foldTSConfigTarget(entry, compat, featureId),
            );
          }
        }
      }
      const segments = compatPath.split('.');
      const rest = segments.slice(1).join('.');

      if (segments[0] === 'api') {
        // api.* paths, e.g. `api.fetch`.
        addJsCompat(lookups.js, segments.slice(1), featureId, false);
      } else if (segments[0] === 'javascript' && segments[1] === 'builtins') {
        // javascript.builtins.* paths, e.g. `javascript.builtins.Promise`.
        addJsCompat(lookups.js, segments.slice(2), featureId, true);
      } else if (segments[0] === 'javascript') {
        if (JAVASCRIPT_RULES.has(rest)) {
          lookups.ruleFeatures.push(['js', rest, featureId]);
        }
      } else if (segments[0] === 'css') {
        if (CSS_RULES.has(rest)) {
          lookups.ruleFeatures.push(['css', rest, featureId]);
        } else {
          addCssCompat(lookups.css, segments.slice(1), featureId);
        }
      } else if (segments[0] === 'html') {
        addHtmlCompat(lookups.html, segments.slice(1), featureId);
      }
    }
  }

  if (tsconfigTargetIndex.size > 0) {
    throw new Error(
      `No web-feature found for ${[...tsconfigTargetIndex.keys()].join(', ')}`,
    );
  }
  for (const [, , reasons] of lookups.tsconfigTargets.values()) {
    reasons.sort();
  }
  for (const [alias, target] of TSCONFIG_TARGET_ALIASES) {
    const entry = lookups.tsconfigTargets.get(target);
    if (entry) lookups.tsconfigTargets.set(alias, entry);
  }
  return lookups;
}

function serialize(value: unknown): string {
  if (value instanceof Map) {
    const entries = [...value].map(
      ([key, entry]) => `[${serialize(key)}, ${serialize(entry)}]`,
    );
    return `new Map([${entries.join(', ')}])`;
  }
  if (Array.isArray(value)) {
    return `[${value.map(serialize).join(', ')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).map(
      ([key, entry]) => `${key}: ${serialize(entry)}`,
    );
    return `{ ${entries.join(', ')} }`;
  }
  return JSON.stringify(value);
}

const { js, css, html, ruleFeatures, statuses, tsconfigTargets } =
  buildLookups();

const output = `// Generated by scripts/generate-lookups.ts from web-features. Do not edit.
// Regenerate with: npm run generate-lookups

import type {
  BaselineStatus,
  CssLookups,
  DetectorLang,
  HtmlLookups,
  JsLookups,
} from './types.js';

export const js: JsLookups = ${serialize(js)};

export const css: CssLookups = ${serialize(css)};

export const html: HtmlLookups = ${serialize(html)};

// [lang, compat path, feature id] for compat paths with a hand-written rule
export const ruleFeatures: [DetectorLang, string, string][] = ${serialize(ruleFeatures)};

// feature id -> [baseline status, baseline low year]
export const statuses = new Map<string, [BaselineStatus, number | null]>(${serialize([...statuses])});

// tsconfig target -> [baseline status, baseline low year, feature id which set the status]
export const tsconfigTargets = new Map<string, [BaselineStatus, number | null, string[]]>(${serialize([...tsconfigTargets])});

// tsconfig targets, oldest first, without aliases
export const tsconfigTargetOrder: string[] = ${serialize(TSCONFIG_TARGETS.map(([target]) => target))};
`;

await writeFile(OUTPUT, output);
