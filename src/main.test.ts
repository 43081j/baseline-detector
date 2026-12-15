import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { features } from 'web-features';
import { JAVASCRIPT_RULES } from './detection/javascript-rules.js';
import {
  detectBaselineTarget,
  detectBaselineTargetForFeatures,
  detectBaselineTargetForSource,
  detectBaselineTargetForTSConfig,
  detectBaselineYear,
  detectBaselineYearForFeatures,
  detectBaselineYearForSource,
  detectBaselineYearForTSConfig,
  detectFeatures,
  detectFeaturesForSource,
  detectTSConfigTargetForBaselineStatus,
  detectTSConfigTargetForBaselineYear,
  type Feature,
  type Range,
  baselineStatusOf,
  yearOf,
} from './main.js';

const noRanges = new Set<Range>();

// Features we don't detect, usually because they don't have a baseline date
const KNOWN_UNDETECTED = new Set([
  'arguments-callee', // deprecated `arguments.callee`; no baseline
  'import-assertions', // deprecated `assert {}` syntax, superseded by `with`; no baseline
  'top-level-await', // needs "await outside any function" analysis; no baseline date
  'unicode-point-escapes', // lives inside string-literal contents
  'import-defer', // Waiting for tree-sitter-javascript/tree-sitter-typescript support
  'retriable-module-loading', // runtime behaviour (failed imports not cached)
]);

function isDetected(compatFeatures: string[]): boolean {
  return compatFeatures.some(
    (compatPath) =>
      compatPath.startsWith('api.') ||
      compatPath.startsWith('javascript.builtins.') ||
      (compatPath.startsWith('javascript.') &&
        JAVASCRIPT_RULES.has(compatPath.slice('javascript.'.length))),
  );
}

it('detects every JS-relevant web-feature except the known exceptions', () => {
  const undetected: string[] = [];
  for (const [id, feature] of Object.entries(features)) {
    if (feature.kind !== 'feature') continue;
    const compat = feature.compat_features;
    if (!compat) continue;
    const jsRelevant = compat.some(
      (compatPath: string) =>
        compatPath.startsWith('api.') || compatPath.startsWith('javascript.'),
    );
    if (jsRelevant && !isDetected(compat)) undetected.push(id);
  }

  expect(undetected.sort()).toEqual([...KNOWN_UNDETECTED].sort());
});

const FIXTURES = ['js', 'ts', 'vue', 'svelte'];
const fixturesDir = fileURLToPath(new URL('../test/fixtures', import.meta.url));

// Writes the given files (keyed by relative path) into a project directory.
async function writeProject(
  dir: string,
  files: Record<string, string>,
): Promise<void> {
  await Promise.all(
    Object.entries(files).map(([name, content]) =>
      writeFile(path.join(dir, name), content),
    ),
  );
}

// Reduces the file-keyed result to a basename -> sorted feature ids map so the
// absolute temp paths don't need to appear in assertions.
function byFile(result: Map<string, Set<Feature>>): Record<string, Feature[]> {
  const out: Record<string, Feature[]> = {};
  for (const [file, fileFeatures] of result) {
    out[path.basename(file)] = [...fileFeatures].toSorted((a, b) =>
      a.id.localeCompare(b.id),
    );
  }
  return out;
}

function featureIds(result: Map<string, Set<Feature>>, file: string): string[] {
  return (byFile(result)[file] ?? []).map((feature) => feature.id);
}

function findGlobalFeature(
  baseline: 'low' | false,
): { id: string; global: string; year: number | null } | null {
  const globals = new Map<string, string>();
  for (const [id, feature] of Object.entries(features)) {
    if (feature.kind !== 'feature' || !feature.compat_features) continue;
    for (const compatPath of feature.compat_features) {
      const segments = compatPath.split('.');
      let name: string | undefined;
      if (segments[0] === 'api' && segments.length === 2) {
        name = segments[1];
      } else if (
        segments[0] === 'javascript' &&
        segments[1] === 'builtins' &&
        segments.length === 3
      ) {
        name = segments[2];
      }
      if (name && !globals.has(name)) globals.set(name, id);
    }
  }

  for (const [global, id] of globals) {
    const feature = features[id];
    if (!feature || feature.kind !== 'feature') continue;
    if (feature.status.baseline !== baseline) continue;
    const lowDate = feature.status.baseline_low_date;
    return { id, global, year: lowDate ? Number(lowDate.slice(0, 4)) : null };
  }
  return null;
}

const lowFeature = findGlobalFeature('low');
const limitedFeature = findGlobalFeature(false);

function findFeatureIds(baseline: 'low' | false, count: number): string[] {
  return Object.entries(features)
    .filter(
      ([, feature]) =>
        feature.kind === 'feature' && feature.status.baseline === baseline,
    )
    .slice(0, count)
    .map(([id]) => id);
}

const lowFeatureIds = findFeatureIds('low', 2);
const limitedFeatureIds = findFeatureIds(false, 2);

describe('detectFeatures', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'baseline-detector-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it.each(FIXTURES)('detects features in the %s fixture', async (name) => {
    const cwd = path.join(fixturesDir, name);
    const result = await detectFeatures({ cwd });

    const normalized = [...result]
      .map(([file, fileFeatures]): [string, string[]] => [
        path.relative(cwd, file),
        Array.from(fileFeatures, (f) => f.id).sort(),
      ])
      .sort(([a], [b]) => a.localeCompare(b));

    expect(Object.fromEntries(normalized)).toMatchSnapshot();
  });

  it('keys results by absolute file path', async () => {
    const cwd = path.join(fixturesDir, 'js');
    const keys = [...(await detectFeatures({ cwd })).keys()];
    expect(keys).toEqual([path.join(cwd, 'index.js')]);
    expect(keys.every((key) => path.isAbsolute(key))).toBe(true);
  });

  it('omits files with no detected features', async () => {
    await writeProject(dir, { 'plain.js': 'var a = 1; a + b;' });
    expect((await detectFeatures({ cwd: dir })).size).toBe(0);
  });

  it('aggregates features from every source file', async () => {
    await writeProject(dir, {
      'a.js': 'fetch("/a");',
      'b.js': 'const x = a ?? b;',
    });
    expect(byFile(await detectFeatures({ cwd: dir }))).toEqual({
      'a.js': [{ id: 'fetch', ranges: new Set([[0, 5]]) }],
      'b.js': [
        { id: 'let-const', ranges: new Set([[0, 17]]) },
        { id: 'nullish-coalescing', ranges: new Set([[10, 16]]) },
      ],
    });
  });

  it('skips files matched by .gitignore', async () => {
    await writeProject(dir, {
      'used.js': 'fetch("/x");',
      'skip.js': 'structuredClone(x);',
      '.gitignore': 'skip.js\n',
    });
    expect(byFile(await detectFeatures({ cwd: dir }))).toEqual({
      'used.js': [{ id: 'fetch', ranges: new Set([[0, 5]]) }],
    });
  });

  it('uses the given typescriptContext instead of creating a program', async () => {
    await writeProject(dir, {
      'b.ts': 'export const v = Promise.withResolvers<number>();',
    });
    const program = ts.createProgram([path.join(dir, 'b.ts')], {
      lib: ['lib.esnext.d.ts'],
      noEmit: true,
    });

    const withTypes = await detectFeatures({
      cwd: dir,
      typescriptContext: { ts, program, checker: program.getTypeChecker() },
    });
    const withoutTypes = await detectFeatures({ cwd: dir });

    expect(featureIds(withTypes, 'b.ts')).toContain('promise-withresolvers');
    expect(featureIds(withoutTypes, 'b.ts')).not.toContain(
      'promise-withresolvers',
    );
  });
});

describe('detectFeaturesForSource', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'baseline-detector-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('detects features in an in-memory source', () => {
    const result = detectFeaturesForSource('x = a ?? b;');
    expect(byFile(result)).toEqual({
      '<source>': [{ id: 'nullish-coalescing', ranges: new Set([[4, 10]]) }],
    });
  });

  it('keys the result by the given file name', () => {
    const result = detectFeaturesForSource('x = a ?? b;', {
      fileName: 'bundle.js',
    });
    expect([...result.keys()]).toEqual(['bundle.js']);
  });

  it('parses using the language implied by the file name', () => {
    const result = detectFeaturesForSource('const x = a as string;', {
      fileName: 'input.ts',
    });
    expect(byFile(result)['input.ts']).toEqual([
      { id: 'let-const', ranges: new Set([[0, 22]]) },
    ]);
  });

  it('detects features in embedded scripts', () => {
    const result = detectFeaturesForSource('<script>x = a ?? b;</script>', {
      fileName: 'App.vue',
    });
    expect(byFile(result)).toEqual({
      'App.vue': [{ id: 'nullish-coalescing', ranges: new Set([[12, 18]]) }],
    });
  });

  it('detects features in style attributes', () => {
    const result = detectFeaturesForSource(
      '<div style="width: 1dvh"><p STYLE=\'width: 1dvh\'></p></div>',
      { fileName: 'index.html' },
    );
    expect(byFile(result)).toEqual({
      'index.html': [
        { id: 'div', ranges: new Set([[1, 4]]) },
        { id: 'p', ranges: new Set([[26, 27]]) },
        {
          id: 'style-attr',
          ranges: new Set([
            [5, 10],
            [28, 33],
          ]),
        },
        {
          id: 'viewport-unit-variants',
          ranges: new Set([
            [20, 23],
            [43, 46],
          ]),
        },
        {
          id: 'width-height',
          ranges: new Set([
            [12, 17],
            [35, 40],
          ]),
        },
      ],
    });
  });

  it('detects HTML elements and attributes', () => {
    const result = detectFeaturesForSource(
      '<dialog popover><img loading="lazy"></dialog>',
      { fileName: 'index.html' },
    );
    expect(byFile(result)['index.html']).toEqual([
      { id: 'dialog', ranges: new Set([[1, 7]]) },
      { id: 'img', ranges: new Set([[17, 20]]) },
      { id: 'loading-lazy', ranges: new Set([[21, 28]]) },
      { id: 'popover', ranges: new Set([[8, 15]]) },
    ]);
  });

  it('detects HTML elements and attributes case-insensitively', () => {
    const result = detectFeaturesForSource('<DIALOG POPOVER></DIALOG>', {
      fileName: 'index.html',
    });
    expect(byFile(result)['index.html']).toEqual([
      { id: 'dialog', ranges: new Set([[1, 7]]) },
      { id: 'popover', ranges: new Set([[8, 15]]) },
    ]);
  });

  it('detects top-level blocks of an HTML document', () => {
    const result = detectFeaturesForSource(
      '<template></template><script></script>',
      { fileName: 'index.html' },
    );
    expect(byFile(result)['index.html']).toEqual([
      { id: 'script', ranges: new Set([[22, 28]]) },
      { id: 'template', ranges: new Set([[1, 9]]) },
    ]);
  });

  it('skips the top-level blocks of a vue component', () => {
    const result = detectFeaturesForSource(
      '<template><template></template></template><script lang="ts"></script><style></style><i18n></i18n>',
      { fileName: 'App.vue' },
    );
    expect(byFile(result)['App.vue']).toEqual([
      { id: 'template', ranges: new Set([[11, 19]]) },
    ]);
  });

  it('skips the top-level blocks of a svelte component', () => {
    const result = detectFeaturesForSource(
      '<script></script><style></style><template></template>',
      { fileName: 'App.svelte' },
    );
    expect(byFile(result)['App.svelte']).toEqual([
      { id: 'template', ranges: new Set([[33, 41]]) },
    ]);
  });

  it('skips components in a component language', () => {
    const result = detectFeaturesForSource(
      '<template><Dialog popover></Dialog><dialog popover></dialog></template>',
      { fileName: 'App.vue' },
    );
    expect(byFile(result)['App.vue']).toEqual([
      { id: 'dialog', ranges: new Set([[36, 42]]) },
      { id: 'popover', ranges: new Set([[43, 50]]) },
    ]);
  });

  it('deduplicates ranges emitted by multiple rules for the same feature', () => {
    const result = detectFeaturesForSource('a { color: #ff00ff80; }', {
      fileName: 'a.css',
    });
    expect(byFile(result)['a.css']).toEqual([
      {
        id: 'color',
        ranges: new Set([[4, 9]]),
      },
      {
        id: 'rgb',
        ranges: new Set([[11, 20]]),
      },
    ]);
  });

  it('sorts ranges by source position', () => {
    const result = detectFeaturesForSource(
      'async function* f() {} const g = async function* () {};',
      { fileName: 'a.js' },
    );
    const file = byFile(result)['a.js']!;
    const feature = file.find((f) => f.id === 'async-generators')!;
    expect([...feature.ranges]).toEqual([
      [0, 22],
      [33, 54],
    ]);
  });

  it('returns an empty map when nothing is detected', () => {
    const result = detectFeaturesForSource('x = 1;');
    expect(result.size).toBe(0);
  });

  it('detects member features using the given typescriptContext', async () => {
    const source = 'export const v = Promise.withResolvers<number>();';
    const fileName = path.join(dir, 'b.ts');
    await writeFile(fileName, source);
    const program = ts.createProgram([fileName], {
      lib: ['lib.esnext.d.ts'],
      noEmit: true,
    });

    const typescriptContext = {
      ts,
      program,
      checker: program.getTypeChecker(),
    };

    const withTypes = detectFeaturesForSource(source, {
      fileName,
      typescriptContext,
    });
    const withoutTypes = detectFeaturesForSource(source, { fileName });

    expect(featureIds(withTypes, 'b.ts')).toContain('promise-withresolvers');
    expect(featureIds(withoutTypes, 'b.ts')).not.toContain(
      'promise-withresolvers',
    );
  });
});

describe('detectBaselineTarget', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'baseline-detector-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('is high with no reasons when only widely available features are used', async () => {
    const cwd = path.join(fixturesDir, 'js');
    expect(await detectBaselineTarget({ cwd })).toEqual({
      status: 'high',
      reasons: [],
    });
  });

  it('defaults to high when nothing is detected', async () => {
    await writeProject(dir, { 'plain.js': 'var a = 1;' });
    expect(await detectBaselineTarget({ cwd: dir })).toEqual({
      status: 'high',
      reasons: [],
    });
  });

  it.skipIf(!lowFeature)(
    'is low with the responsible feature when a newly available feature is used',
    async () => {
      await writeProject(dir, { 'index.js': `${lowFeature!.global};` });
      expect(await detectBaselineTarget({ cwd: dir })).toEqual({
        status: 'low',
        reasons: [lowFeature!.id],
      });
    },
  );

  it.skipIf(!limitedFeature)(
    'is false with the responsible feature when a limited availability feature is used',
    async () => {
      await writeProject(dir, { 'index.js': `${limitedFeature!.global};` });
      expect(await detectBaselineTarget({ cwd: dir })).toEqual({
        status: false,
        reasons: [limitedFeature!.id],
      });
    },
  );
});

describe('detectBaselineYear', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'baseline-detector-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns the latest baseline year among detected features', async () => {
    const cwd = path.join(fixturesDir, 'js');
    expect(await detectBaselineYear({ cwd })).toBe(2020);
  });

  it('takes the maximum year across features', async () => {
    await writeProject(dir, {
      'old.js': 'const x = a ?? b;',
      'new.js': 'structuredClone(x);',
    });
    expect(await detectBaselineYear({ cwd: dir })).toBe(2022);
  });

  it.skipIf(!lowFeature)(
    'returns the year of a newly available feature',
    async () => {
      await writeProject(dir, { 'index.js': `${lowFeature!.global};` });
      expect(await detectBaselineYear({ cwd: dir })).toBe(lowFeature!.year);
    },
  );

  it('returns null when no features are detected', async () => {
    await writeProject(dir, { 'plain.js': 'var a = 1;' });
    expect(await detectBaselineYear({ cwd: dir })).toBeNull();
  });

  it.skipIf(!limitedFeature)(
    'returns null when a limited availability feature is used',
    async () => {
      await writeProject(dir, { 'index.js': `${limitedFeature!.global};` });
      expect(await detectBaselineYear({ cwd: dir })).toBeNull();
    },
  );
});

describe('detectBaselineTargetForFeatures', () => {
  it('defaults to high when given no features', () => {
    expect(detectBaselineTargetForFeatures(new Map())).toEqual({
      status: 'high',
      reasons: [],
    });
  });

  it('is high with no reasons when every feature is widely available', () => {
    const input = new Map<string, Set<Feature>>([
      ['a.js', new Set<Feature>([{ id: 'fetch', ranges: noRanges }])],
      [
        'b.js',
        new Set<Feature>([
          { id: 'nullish-coalescing', ranges: noRanges },
          { id: 'structured-clone', ranges: noRanges },
        ]),
      ],
    ]);
    expect(detectBaselineTargetForFeatures(input)).toEqual({
      status: 'high',
      reasons: [],
    });
  });

  it('ignores unknown feature ids', () => {
    const input = new Map<string, Set<Feature>>([
      [
        'a.js',
        new Set<Feature>([
          { id: 'fetch', ranges: noRanges },
          { id: 'not-a-real-feature', ranges: noRanges },
        ]),
      ],
    ]);
    expect(detectBaselineTargetForFeatures(input)).toEqual({
      status: 'high',
      reasons: [],
    });
  });

  it.skipIf(!lowFeature)(
    'is low with the responsible feature when a newly available feature is present',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([
            { id: 'fetch', ranges: noRanges },
            { id: lowFeature!.id, ranges: noRanges },
          ]),
        ],
      ]);
      expect(detectBaselineTargetForFeatures(input)).toEqual({
        status: 'low',
        reasons: [lowFeature!.id],
      });
    },
  );

  it.skipIf(!limitedFeature)(
    'is false with the responsible feature when a limited availability feature is present',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([
            { id: 'fetch', ranges: noRanges },
            { id: limitedFeature!.id, ranges: noRanges },
          ]),
        ],
      ]);
      expect(detectBaselineTargetForFeatures(input)).toEqual({
        status: false,
        reasons: [limitedFeature!.id],
      });
    },
  );

  it.skipIf(!lowFeature || !limitedFeature)(
    'prefers limited availability over newly available',
    () => {
      const input = new Map<string, Set<Feature>>([
        ['a.js', new Set<Feature>([{ id: lowFeature!.id, ranges: noRanges }])],
        [
          'b.js',
          new Set<Feature>([{ id: limitedFeature!.id, ranges: noRanges }]),
        ],
      ]);
      expect(detectBaselineTargetForFeatures(input)).toEqual({
        status: false,
        reasons: [limitedFeature!.id],
      });
    },
  );

  it.skipIf(lowFeatureIds.length < 2)(
    'lists every newly available feature',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([{ id: lowFeatureIds[0]!, ranges: noRanges }]),
        ],
        [
          'b.js',
          new Set<Feature>([
            { id: 'fetch', ranges: noRanges },
            { id: lowFeatureIds[1]!, ranges: noRanges },
          ]),
        ],
      ]);
      expect(detectBaselineTargetForFeatures(input)).toEqual({
        status: 'low',
        reasons: lowFeatureIds,
      });
    },
  );

  it.skipIf(limitedFeatureIds.length < 2 || !lowFeature)(
    'lists every limited availability feature and no newly available ones',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([
            { id: limitedFeatureIds[0]!, ranges: noRanges },
            { id: lowFeature!.id, ranges: noRanges },
          ]),
        ],
        [
          'b.js',
          new Set<Feature>([{ id: limitedFeatureIds[1]!, ranges: noRanges }]),
        ],
      ]);
      expect(detectBaselineTargetForFeatures(input)).toEqual({
        status: false,
        reasons: limitedFeatureIds,
      });
    },
  );

  it.skipIf(lowFeatureIds.length < 2)(
    'sorts newly available reasons regardless of detection order',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([{ id: lowFeatureIds[1]!, ranges: noRanges }]),
        ],
        [
          'b.js',
          new Set<Feature>([{ id: lowFeatureIds[0]!, ranges: noRanges }]),
        ],
      ]);
      expect(detectBaselineTargetForFeatures(input)).toEqual({
        status: 'low',
        reasons: [...lowFeatureIds].sort(),
      });
    },
  );

  it.skipIf(limitedFeatureIds.length < 2)(
    'sorts limited availability reasons regardless of detection order',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([
            { id: limitedFeatureIds[1]!, ranges: noRanges },
            { id: limitedFeatureIds[0]!, ranges: noRanges },
          ]),
        ],
      ]);
      expect(detectBaselineTargetForFeatures(input)).toEqual({
        status: false,
        reasons: [...limitedFeatureIds].sort(),
      });
    },
  );

  it.skipIf(!lowFeature)('lists a feature used in several files once', () => {
    const input = new Map<string, Set<Feature>>([
      ['a.js', new Set<Feature>([{ id: lowFeature!.id, ranges: noRanges }])],
      ['b.js', new Set<Feature>([{ id: lowFeature!.id, ranges: noRanges }])],
    ]);
    expect(detectBaselineTargetForFeatures(input)).toEqual({
      status: 'low',
      reasons: [lowFeature!.id],
    });
  });
});

describe('detectBaselineYearForFeatures', () => {
  it('returns null when given no features', () => {
    expect(detectBaselineYearForFeatures(new Map())).toBeNull();
  });

  it('takes the maximum year across files', () => {
    const input = new Map<string, Set<Feature>>([
      [
        'old.js',
        new Set<Feature>([{ id: 'nullish-coalescing', ranges: noRanges }]),
      ],
      [
        'new.js',
        new Set<Feature>([{ id: 'structured-clone', ranges: noRanges }]),
      ],
    ]);
    expect(detectBaselineYearForFeatures(input)).toBe(2022);
  });

  it('deduplicates features seen in multiple files', () => {
    const input = new Map<string, Set<Feature>>([
      [
        'a.js',
        new Set<Feature>([{ id: 'nullish-coalescing', ranges: noRanges }]),
      ],
      [
        'b.js',
        new Set<Feature>([{ id: 'nullish-coalescing', ranges: noRanges }]),
      ],
    ]);
    expect(detectBaselineYearForFeatures(input)).toBe(2020);
  });

  it('returns null when a feature id is unknown', () => {
    const input = new Map<string, Set<Feature>>([
      [
        'a.js',
        new Set<Feature>([
          { id: 'fetch', ranges: noRanges },
          { id: 'not-a-real-feature', ranges: noRanges },
        ]),
      ],
    ]);
    expect(detectBaselineYearForFeatures(input)).toBeNull();
  });

  it.skipIf(!lowFeature)(
    'returns the year of a newly available feature',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([
            { id: 'fetch', ranges: noRanges },
            { id: lowFeature!.id, ranges: noRanges },
          ]),
        ],
      ]);
      expect(detectBaselineYearForFeatures(input)).toBe(lowFeature!.year);
    },
  );

  it.skipIf(!limitedFeature)(
    'returns null when a limited availability feature is present',
    () => {
      const input = new Map<string, Set<Feature>>([
        [
          'a.js',
          new Set<Feature>([
            { id: 'fetch', ranges: noRanges },
            { id: limitedFeature!.id, ranges: noRanges },
          ]),
        ],
      ]);
      expect(detectBaselineYearForFeatures(input)).toBeNull();
    },
  );
});

describe('detectBaselineTargetForSource', () => {
  it('defaults to high when nothing is detected', () => {
    expect(detectBaselineTargetForSource('x = 1;')).toEqual({
      status: 'high',
      reasons: [],
    });
  });

  it.skipIf(!lowFeature)(
    'is low with the responsible feature when a newly available feature is used',
    () => {
      expect(detectBaselineTargetForSource(`${lowFeature!.global};`)).toEqual({
        status: 'low',
        reasons: [lowFeature!.id],
      });
    },
  );

  it.skipIf(!limitedFeature)(
    'is false with the responsible feature when a limited availability feature is used',
    () => {
      expect(
        detectBaselineTargetForSource(`${limitedFeature!.global};`),
      ).toEqual({
        status: false,
        reasons: [limitedFeature!.id],
      });
    },
  );

  it('respects the language implied by the file name', () => {
    expect(
      detectBaselineTargetForSource('<script>x = a ?? b;</script>', {
        fileName: 'App.vue',
      }),
    ).toEqual({ status: 'high', reasons: [] });
  });
});

describe('detectBaselineYearForSource', () => {
  it('returns the latest baseline year among detected features', () => {
    expect(detectBaselineYearForSource('x = a ?? b; structuredClone(x);')).toBe(
      2022,
    );
  });

  it('returns null when nothing is detected', () => {
    expect(detectBaselineYearForSource('x = 1;')).toBeNull();
  });

  it.skipIf(!limitedFeature)(
    'returns null when a limited availability feature is used',
    () => {
      expect(
        detectBaselineYearForSource(`${limitedFeature!.global};`),
      ).toBeNull();
    },
  );

  it('respects the language implied by the file name', () => {
    expect(
      detectBaselineYearForSource('<script>x = a ?? b;</script>', {
        fileName: 'App.vue',
      }),
    ).toBe(2020);
  });
});

describe('baselineStatusOf', () => {
  it('returns high for a widely available feature', () => {
    expect(baselineStatusOf('fetch')).toBe('high');
  });

  it.skipIf(!lowFeature)('returns low for a newly available feature', () => {
    expect(baselineStatusOf(lowFeature!.id)).toBe('low');
  });

  it.skipIf(!limitedFeature)(
    'returns false for a limited availability feature',
    () => {
      expect(baselineStatusOf(limitedFeature!.id)).toBe(false);
    },
  );

  it('returns null for an unknown feature id', () => {
    expect(baselineStatusOf('not-a-real-feature')).toBeNull();
  });
});

describe('yearOf', () => {
  it('returns the baseline year of a feature', () => {
    expect(yearOf('nullish-coalescing')).toBe(2020);
    expect(yearOf('structured-clone')).toBe(2022);
  });

  it.skipIf(!limitedFeature)(
    'returns null for a limited availability feature',
    () => {
      expect(yearOf(limitedFeature!.id)).toBeNull();
    },
  );

  it('returns null for an unknown feature id', () => {
    expect(yearOf('not-a-real-feature')).toBeNull();
  });
});

describe('detectBaseline*ForTSConfig', () => {
  it.each(
    Object.keys(ts.ScriptTarget)
      .filter((key) => key.startsWith('ES'))
      .map((key) => key.toLowerCase()),
  )('finds TypeScript target %s', (target) => {
    const tsconfig = { compilerOptions: { target } };
    expect(detectBaselineTargetForTSConfig(tsconfig)).not.toBeNull();
  });

  it.each([
    ['no compilerOptions', {}],
    ['no target', { compilerOptions: { strict: true } }],
    ['only extends', { extends: './base.json' }],
    ['a non-string target', { compilerOptions: { target: 2022 } }],
    ['an unknown target', { compilerOptions: { target: 'es1999' } }],
    ['a non-object', 'es2022'],
  ])('returns null for %s', (_, tsconfig) => {
    expect(detectBaselineTargetForTSConfig(tsconfig)).toBeNull();
    expect(detectBaselineYearForTSConfig(tsconfig)).toBeNull();
  });

  it.each([
    ['es5', 'high', [], null],
    ['ES6', 'high', [], 2017],
    ['es2017', 'high', [], 2017],
    ['es2018', 'high', [], 2020],
    ['es2021', 'high', [], 2020],
    ['es2022', 'high', [], 2023],
    ['es2025', 'high', [], 2023],
    ['esnext', false, ['explicit-resource-management'], null],
  ])(
    'maps %s to status %s, reasons %j, year %s',
    (target, status, reasons, year) => {
      const tsconfig = { compilerOptions: { target } };
      expect(detectBaselineTargetForTSConfig(tsconfig)).toEqual({
        status,
        reasons,
      });
      expect(detectBaselineYearForTSConfig(tsconfig)).toBe(year);
    },
  );
});

describe('detectTSConfigTargetForBaseline*', () => {
  it.each<['high' | 'low', string]>([
    ['high', 'es2025'],
    ['low', 'es2025'],
  ])('maps status %s to %s', (status, target) => {
    expect(detectTSConfigTargetForBaselineStatus(status)).toBe(target);
  });

  it.each([
    [2016, 'es5'],
    [2017, 'es2017'],
    [2019, 'es2017'],
    [2020, 'es2021'],
    [2022, 'es2021'],
    [2023, 'es2025'],
    [2030, 'es2025'],
  ])('maps year %i to %s', (year, target) => {
    expect(detectTSConfigTargetForBaselineYear(year)).toBe(target);
  });
});
