import { parse, Lang } from '@ast-grep/napi';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import ignore from 'ignore';
import { glob } from 'tinyglobby';
import { createTypeScriptContext } from './typescript.js';
import type { TypeContext } from './typescript.js';
import { detectorLang, detectors } from './detectors.js';
import { type EmbeddedSource, extractEmbedded } from './embedded.js';
import { tsconfigTargetOrder, tsconfigTargets } from './lookups.js';
import { baselineStatusOf, yearOf } from './statuses.js';
import type {
  BaselineTarget,
  DetectorLang,
  DetectOptions,
  DetectSourceOptions,
  Range,
  Feature,
  FeatureMap,
  BaselineStatus,
  HtmlLang,
} from './types.js';
import type { Emitter } from './detection/detector.js';

export type {
  BaselineStatus,
  BaselineTarget,
  DetectOptions,
  DetectSourceOptions,
  Feature,
  FeatureMap,
  Range,
} from './types.js';
export { baselineStatusOf, yearOf } from './statuses.js';

const SOURCE_GLOBS = [
  '**/*.js',
  '**/*.jsx',
  '**/*.mjs',
  '**/*.cjs',
  '**/*.ts',
  '**/*.mts',
  '**/*.cts',
  '**/*.tsx',
  '**/*.vue',
  '**/*.svelte',
  '**/*.html',
  '**/*.css',
];

// Files whose sources live inside `<script>` and `<style>` blocks rather than
// being the whole file. Their scripts aren't part of the TypeScript program, so
// they're analysed without type information.
const EMBEDDED_EXTENSIONS = new Map<string, HtmlLang>([
  ['.vue', 'vue'],
  ['.svelte', 'svelte'],
  ['.html', 'html'],
]);

function embeddedLang(file: string): HtmlLang | undefined {
  return EMBEDDED_EXTENSIONS.get(path.extname(file));
}

function isEmbedded(file: string): boolean {
  return embeddedLang(file) !== undefined;
}

function langForFile(file: string): Lang {
  switch (path.extname(file)) {
    case '.ts':
    case '.mts':
    case '.cts':
      return Lang.TypeScript;
    case '.tsx':
      return Lang.Tsx;
    case '.css':
      return Lang.Css;
    default:
      return Lang.JavaScript;
  }
}

// Plain script files
function isScriptFile(file: string): boolean {
  return !isEmbedded(file) && langForFile(file) !== Lang.Css;
}

async function inferSourceDir(cwd: string): Promise<string> {
  try {
    const config: { compilerOptions?: { rootDir?: unknown } } = JSON.parse(
      await readFile(path.join(cwd, 'tsconfig.json'), 'utf8'),
    );
    const rootDir = config.compilerOptions?.rootDir;
    if (typeof rootDir === 'string') {
      return path.resolve(cwd, rootDir);
    }
  } catch {
    // couldn't find it, fall back to cwd
  }
  return cwd;
}

async function getSourceFiles(cwd: string): Promise<string[]> {
  const dir = await inferSourceDir(cwd);
  const ignorer = ignore().add(['node_modules', '.git']);

  try {
    ignorer.add(await readFile(path.join(cwd, '.gitignore'), 'utf8'));
  } catch {
    // no .gitignore, forget about it
  }

  const files = await glob(SOURCE_GLOBS, {
    cwd: dir,
    absolute: true,
    expandDirectories: false,
    ignore: ['**/node_modules/**', '**/.git/**'],
  });
  return files.filter((file) => !ignorer.ignores(path.relative(cwd, file)));
}

function runDetectors(
  lang: Lang,
  code: string,
  types: TypeContext | null,
  emit: Emitter,
  sourceLang: DetectorLang,
): void {
  const root = parse(lang, code).root();
  for (const detector of detectors) {
    if (detector.lang !== sourceLang) continue;
    const { rule, visit } = detector;
    for (const node of root.findAll({ rule })) {
      visit(node, emit, types);
    }
  }
}

function emitEmbedded(embedded: EmbeddedSource, emit: Emitter): Emitter {
  return (featureId: string, range: Range): void => {
    const [start, end] = range;
    const [embeddedStart] = embedded.range;
    const adjustedRange: Range = [start + embeddedStart, end + embeddedStart];
    emit(featureId, adjustedRange);
  };
}

function detectInFile(
  file: string,
  source: string,
  types: TypeContext | null,
): Set<Feature> {
  const found = new Map<string, Map<string, Range>>();
  const emit: Emitter = (featureId, range) => {
    const rangeMap = found.get(featureId) ?? new Map<string, Range>();
    const rangeKey = `${range[0]}-${range[1]}`;
    rangeMap.set(rangeKey, range);
    found.set(featureId, rangeMap);
  };

  const htmlLang = embeddedLang(file);
  if (htmlLang) {
    runDetectors(Lang.Html, source, null, emit, htmlLang);
    for (const embedded of extractEmbedded(source)) {
      runDetectors(
        embedded.lang,
        embedded.code,
        null,
        emitEmbedded(embedded, emit),
        detectorLang(embedded.lang),
      );
    }
  } else {
    const lang = langForFile(file);
    runDetectors(lang, source, types, emit, detectorLang(lang));
  }
  return new Set<Feature>(
    Array.from(found, ([id, rangeMap]) => ({
      id,
      ranges: new Set(
        [...rangeMap.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
      ),
    })),
  );
}

export function detectFeaturesForSource(
  source: string,
  options?: DetectSourceOptions,
): FeatureMap {
  const fileName = options?.fileName ?? '<source>';
  const context = options?.typescriptContext;
  const sourceFile = isScriptFile(fileName)
    ? context?.program.getSourceFile(fileName)
    : undefined;
  const types: TypeContext | null =
    context && sourceFile ? { ...context, sourceFile } : null;
  const found = detectInFile(fileName, source, types);
  return found.size > 0
    ? new Map<string, Set<Feature>>([[fileName, found]])
    : new Map();
}

export async function detectFeatures(
  options?: DetectOptions,
): Promise<FeatureMap> {
  const cwd = options?.cwd ?? process.cwd();
  const files = await getSourceFiles(cwd);

  const baseContext =
    options?.typescriptContext ??
    createTypeScriptContext(cwd, files.filter(isScriptFile));

  const results = new Map<string, Set<Feature>>();
  for (const file of files) {
    // oxlint-disable-next-line no-await-in-loop
    const source = await readFile(file, 'utf8');

    const sourceFile = isScriptFile(file)
      ? baseContext?.program.getSourceFile(file)
      : undefined;
    const types: TypeContext | null =
      baseContext && sourceFile ? { ...baseContext, sourceFile } : null;
    const found = detectInFile(file, source, types);

    if (found.size > 0) {
      results.set(file, found);
    }
  }

  return results;
}

function collectFeatureIds(input: FeatureMap): Set<string> {
  const all = new Set<string>();
  for (const features of input.values()) {
    for (const feature of features) {
      all.add(feature.id);
    }
  }
  return all;
}

export function detectBaselineTargetForFeatures(
  input: FeatureMap,
): BaselineTarget {
  const ids = collectFeatureIds(input);

  const limited: string[] = [];
  const low: string[] = [];
  for (const id of ids) {
    const status = baselineStatusOf(id);
    if (status === false) limited.push(id);
    else if (status === 'low') low.push(id);
  }
  if (limited.length > 0) {
    limited.sort();
    return { status: false, reasons: limited };
  }
  if (low.length > 0) {
    low.sort();
    return { status: 'low', reasons: low };
  }
  return { status: 'high', reasons: [] };
}

export function detectBaselineTargetForSource(
  source: string,
  options?: DetectSourceOptions,
): BaselineTarget {
  const result = detectFeaturesForSource(source, options);
  const target = detectBaselineTargetForFeatures(result);
  return target;
}

export async function detectBaselineTarget(
  options?: DetectOptions,
): Promise<BaselineTarget> {
  const result = await detectFeatures(options);
  const target = detectBaselineTargetForFeatures(result);
  return target;
}
export function detectBaselineYearForFeatures(
  input: FeatureMap,
): number | null {
  const ids = collectFeatureIds(input);

  let year: number | null = null;
  for (const id of ids) {
    const featureYear = yearOf(id);
    if (!featureYear) return null;
    if (year === null || featureYear > year) {
      year = featureYear;
    }
  }
  return year;
}

export function detectBaselineYearForSource(
  source: string,
  options?: DetectSourceOptions,
): number | null {
  const result = detectFeaturesForSource(source, options);
  const year = detectBaselineYearForFeatures(result);
  return year;
}

export async function detectBaselineYear(
  options?: DetectOptions,
): Promise<number | null> {
  const result = await detectFeatures(options);
  const year = detectBaselineYearForFeatures(result);
  return year;
}

// Looks up `compilerOptions.target` of a parsed tsconfig. `extends` isn't
// followed, so a target inherited from another config isn't found.
function lookupTSConfigTarget(
  tsconfig: unknown,
): [BaselineStatus, number | null, string[]] | null {
  if (
    typeof tsconfig !== 'object' ||
    tsconfig === null ||
    !('compilerOptions' in tsconfig)
  ) {
    return null;
  }
  const { compilerOptions } = tsconfig;
  if (
    typeof compilerOptions !== 'object' ||
    compilerOptions === null ||
    !('target' in compilerOptions) ||
    typeof compilerOptions.target !== 'string'
  ) {
    return null;
  }
  return tsconfigTargets.get(compilerOptions.target.toLowerCase()) ?? null;
}

export function detectBaselineTargetForTSConfig(
  tsconfig: unknown,
): BaselineTarget | null {
  const entry = lookupTSConfigTarget(tsconfig);
  return entry ? { status: entry[0], reasons: [...entry[2]] } : null;
}

export function detectBaselineYearForTSConfig(
  tsconfig: unknown,
): number | null {
  return lookupTSConfigTarget(tsconfig)?.[1] ?? null;
}

// The newest tsconfig target whose entry passes. Each target contains the
// syntax of every older one, so the first failing target ends the walk.
function newestTSConfigTarget(
  passes: (entry: [BaselineStatus, number | null, string[]]) => boolean,
): string | null {
  let newest: string | null = null;
  for (const target of tsconfigTargetOrder) {
    const entry = tsconfigTargets.get(target);
    if (!entry || !passes(entry)) break;
    newest = target;
  }
  return newest;
}

export function detectTSConfigTargetForBaselineStatus(
  status: 'high' | 'low',
): string | null {
  return newestTSConfigTarget(
    ([targetStatus]) =>
      targetStatus === 'high' || (status === 'low' && targetStatus === 'low'),
  );
}

export function detectTSConfigTargetForBaselineYear(
  year: number,
): string | null {
  return newestTSConfigTarget(
    ([status, targetYear]) =>
      status !== false && (targetYear === null || targetYear <= year),
  );
}
