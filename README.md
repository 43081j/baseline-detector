# baseline-detector

Detects the [Baseline](https://web.dev/baseline) target of a project based on its source code.

`baseline-detector` statically analyses the sources in a project, maps the web platform features it uses to their [`web-features`](https://github.com/web-platform-dx/web-features) Baseline status, and reports the overall Baseline target the project requires.

Supports:

- JavaScript and TypeScript sources, including JSX/TSX.
- CSS
- Vue (`.vue`)
- Svelte (`.svelte`)

## Install

```sh
npm install baseline-detector
```

TypeScript is an optional peer dependency. When it is available, type information is used to improve detection accuracy.

## Usage as a CLI

```sh
npx baseline-detector target
# low
#   set-methods

npx baseline-detector year
# 2023

npx baseline-detector features
# /code/foo.ts
#   async-await
#   let-const
```

`target` prints `high`, `low` or `limited`, followed by the feature that determined it.

## Usage

```ts
import {
  detectFeatures,
  detectBaselineTarget,
  detectBaselineYear,
} from 'baseline-detector';

const target = await detectBaselineTarget();
console.log(target); // e.g. { status: 'low', reasons: ['set-methods'] }

// The Baseline year the project targets (newest feature it relies on),
// or null if any feature is not yet Baseline.
const year = await detectBaselineYear();
console.log(year); // e.g. 2023

// The raw features detected, grouped by file. Each feature has its
// web-features ID and the [start, end] source offsets where it was found.
const featuresByFile = await detectFeatures();
for (const [file, features] of featuresByFile) {
  for (const { id, ranges } of features) {
    console.log(file, id, [...ranges]);
  }
}
```

If you already have the result of `detectFeatures`, the `*ForFeatures` variants compute the target and year from it without analysing the sources again:

```ts
import {
  detectFeatures,
  detectBaselineTargetForFeatures,
  detectBaselineYearForFeatures,
} from 'baseline-detector';

const features = await detectFeatures();
const target = detectBaselineTargetForFeatures(features);
const year = detectBaselineYearForFeatures(features);
```

To analyse a single in-memory source instead of a project, use the `*ForSource` variants:

```ts
import {
  detectFeaturesForSource,
  detectBaselineTargetForSource,
  detectBaselineYearForSource,
} from 'baseline-detector';

const source = 'const x = a ?? b;';
const features = detectFeaturesForSource(source, { fileName: 'input.js' });
const target = detectBaselineTargetForSource(source);
const year = detectBaselineYearForSource(source);
```

To use type information from an existing TypeScript program, pass it as `typescriptContext`:

```ts
const features = detectFeaturesForSource(source, {
  fileName: '/path/to/project/src/input.ts',
  typescriptContext: { ts, program, checker: program.getTypeChecker() },
});
```

To look up a single feature's Baseline status or year:

```ts
import { baselineStatusOf, yearOf } from 'baseline-detector';

baselineStatusOf('array-flat'); // 'high'
yearOf('array-flat'); // 2020
```

To find the Baseline target implied by a tsconfig's `target`, pass the parsed tsconfig to the `*ForTSConfig` variants. They look at the syntax TypeScript leaves untouched for that target. `extends` isn't followed:

```ts
import {
  detectBaselineTargetForTSConfig,
  detectBaselineYearForTSConfig,
} from 'baseline-detector';

const tsconfig = { compilerOptions: { target: 'es2022' } };
const target = detectBaselineTargetForTSConfig(tsconfig); // { status: 'high', reasons: [] }
const year = detectBaselineYearForTSConfig(tsconfig); // 2023
```

The other way around, `detectTSConfigTargetFor*` gives the newest tsconfig `target` a Baseline status or year allows:

```ts
import {
  detectTSConfigTargetForBaselineStatus,
  detectTSConfigTargetForBaselineYear,
} from 'baseline-detector';

detectTSConfigTargetForBaselineStatus('high'); // 'es2025'
detectTSConfigTargetForBaselineYear(2020); // 'es2021'
```

By default the project in the current working directory is analysed. Pass a `cwd` to point elsewhere:

```ts
await detectBaselineTarget({ cwd: '/path/to/project' });
```

Source files are discovered from the directory's `tsconfig.json` `rootDir` (falling back to the `cwd`), respecting `.gitignore`. JavaScript, TypeScript (`.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`, `.jsx`, `.tsx`) and CSS (`.css`) files are analysed, along with the `<script>` and `<style>` blocks of `.html`, `.vue` and `.svelte` files. Style blocks in a preprocessor language (e.g. `lang="scss"`) are skipped.

### API

| Export | Description |
| --- | --- |
| `detectFeatures(options?)` | Resolves to a `FeatureMap` (`Map<file, Set<Feature>>`) of features detected per file. Each `Feature` is `{ id, ranges }`, where `ranges` is a `Set` of `[start, end]` source offsets. `options.typescriptContext` (`{ ts, program, checker }`) reuses an existing TypeScript program. |
| `detectFeaturesForSource(source, options?)` | As `detectFeatures`, but for a single in-memory source. `options.fileName` (default `'<source>'`) keys the result and picks the language by extension. `options.typescriptContext` is as for `detectFeatures`. |
| `detectBaselineTarget(options?)` | Resolves to a `BaselineTarget`, `{ status, reasons }`, where `status` is the project's overall `BaselineStatus` (`'high'`, `'low'`, or `false`) and `reasons` lists the IDs of every feature at that status (empty when `status` is `'high'`). |
| `detectBaselineYear(options?)` | Resolves to the newest Baseline year the project targets, or `null`. |
| `detectBaselineTargetForFeatures(features)` | As `detectBaselineTarget`, but computed from an already detected `FeatureMap` of features. |
| `detectBaselineYearForFeatures(features)` | As `detectBaselineYear`, but computed from an already detected `FeatureMap` of features. |
| `detectBaselineTargetForSource(source, options?)` | As `detectBaselineTarget`, but computed from a single in-memory source. Takes the same options as `detectFeaturesForSource`. |
| `detectBaselineYearForSource(source, options?)` | As `detectBaselineYear`, but computed from a single in-memory source. Takes the same options as `detectFeaturesForSource`. |
| `baselineStatusOf(featureId)` | The `BaselineStatus` of a single feature, or `null` if unknown. |
| `yearOf(featureId)` | The year a single feature became Baseline, or `null` if it isn't Baseline or is unknown. |
| `detectBaselineTargetForTSConfig(tsconfig)` | Returns the `BaselineTarget` of the syntax TypeScript leaves untouched for a parsed tsconfig's `compilerOptions.target`, or `null` when it has no known target. `extends` isn't followed. |
| `detectBaselineYearForTSConfig(tsconfig)` | As `detectBaselineTargetForTSConfig`, but returns the newest Baseline year of that syntax, or `null`. |
| `detectTSConfigTargetForBaselineStatus(status)` | Returns the newest tsconfig `target` whose syntax is all at least `status` (`'high'` or `'low'`), or `null`. |
| `detectTSConfigTargetForBaselineYear(year)` | Returns the newest tsconfig `target` whose syntax is all Baseline by `year`, or `null`. |

## License

MIT
