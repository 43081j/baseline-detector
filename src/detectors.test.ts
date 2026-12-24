import { parse, Lang } from '@ast-grep/napi';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectorLang, detectors } from './detectors.js';
import { createTypeScriptContext } from './typescript.js';
import type { TypeContext } from './typescript.js';

function detect(
  source: string,
  lang: Lang,
  types: TypeContext | null,
): string[] {
  const root = parse(lang, source).root();
  const found = new Set<string>();
  const sourceLang = detectorLang(lang);
  for (const detector of detectors) {
    if (detector.lang !== sourceLang) continue;
    const { rule, visit } = detector;
    for (const node of root.findAll({ rule })) {
      visit(node, (id) => found.add(id), types);
    }
  }
  return [...found].sort();
}

// Builds a type context for an inline TypeScript snippet by compiling it as a
// throwaway file. The parsed source stays in the program, so the file can be
// removed straight away.
function makeTypeContext(source: string): TypeContext {
  const dir = mkdtempSync(path.join(tmpdir(), 'baseline-detector-'));
  const file = path.join(dir, 'input.ts');
  writeFileSync(file, source);
  try {
    const base = createTypeScriptContext(process.cwd(), [file]);
    const sourceFile = base?.program.getSourceFile(file);
    if (!base || !sourceFile) {
      throw new Error('failed to create type context');
    }
    return { ...base, sourceFile };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const cases: Array<{ name: string; code: string; expected: string[] }> = [
  { name: 'optional chaining', code: 'a?.b;', expected: ['object-object'] },
  {
    name: 'nullish coalescing',
    code: 'x = a ?? b;',
    expected: ['nullish-coalescing'],
  },
  {
    name: 'nullish coalescing assignment',
    code: 'a ??= b;',
    expected: ['nullish-coalescing'],
  },
  {
    name: 'logical assignment',
    code: 'a ||= b; a &&= b;',
    expected: ['logical-assignments'],
  },
  {
    name: 'exponentiation',
    code: 'x = a ** b; a **= b;',
    expected: ['exponentiation'],
  },
  { name: 'spread', code: 'foo(...a);', expected: ['spread'] },
  {
    name: 'destructuring',
    code: 'foo(({ a }) => a);',
    expected: ['destructuring', 'functions'],
  },
  {
    name: 'async/await',
    code: 'async function f() { await g(); }',
    expected: ['async-await'],
  },
  { name: 'arrow function', code: 'foo(() => 1);', expected: ['functions'] },
  {
    name: 'private class fields',
    code: 'class A { #x = 1; }',
    expected: ['class-syntax'],
  },
  {
    name: 'template literals',
    code: 'foo(`hi`);',
    expected: ['template-literals'],
  },
  { name: 'generator', code: 'function* g() {}', expected: ['generators'] },
  {
    name: 'async generator',
    code: 'async function* g() {}',
    expected: ['async-generators', 'generators'],
  },
  { name: 'dynamic import', code: 'import("x");', expected: ['js-modules'] },
  { name: 'import.meta', code: 'import.meta.url;', expected: ['js-modules'] },
  {
    name: 'optional catch binding',
    code: 'try { a(); } catch { b(); }',
    expected: ['optional-catch-binding'],
  },
  {
    name: 'static initialization block',
    code: 'class A { static { x = 1; } }',
    expected: ['class-syntax'],
  },
  { name: 'class declaration', code: 'class A {}', expected: ['class-syntax'] },
  {
    name: 'class expression',
    code: 'foo(class {});',
    expected: ['class-syntax'],
  },
  {
    name: 'numeric separators',
    code: 'foo(1_000);',
    expected: ['numeric-separators'],
  },
  {
    name: 'hashbang comment',
    code: '#!/usr/bin/env node\nfoo();',
    expected: ['hashbang-comments'],
  },
  { name: 'const declaration', code: 'const a = 1;', expected: ['let-const'] },
  { name: 'fetch global', code: 'fetch("/x");', expected: ['fetch'] },
  { name: 'Promise global', code: 'Promise.resolve();', expected: ['promise'] },
  {
    name: 'structuredClone global',
    code: 'structuredClone(x);',
    expected: ['structured-clone'],
  },
  { name: 'plain code emits nothing', code: 'var a = 1; a + b;', expected: [] },
];

const typedCases: Array<{ name: string; code: string; expected: string[] }> = [
  {
    name: 'Array.prototype.find',
    code: 'const a: number[] = []; a.find((x) => x === 1);',
    expected: ['array-find', 'functions', 'let-const'],
  },
  {
    name: 'Array.prototype.flat',
    code: 'const a: number[][] = []; a.flat();',
    expected: ['array-flat', 'let-const'],
  },
  {
    name: 'String.prototype.replaceAll',
    code: 'const s = "x"; s.replaceAll("a", "b");',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a type-checked global',
    code: 'fetch("/x");',
    expected: ['fetch'],
  },
  {
    name: 'a shadowed global is ignored',
    code: 'const fetch = 1; fetch;',
    expected: ['let-const'],
  },
  {
    name: 'a static API member',
    code: 'AbortSignal.any([]);',
    expected: ['aborting', 'abortsignal-any'],
  },
  {
    name: 'an instance API member',
    code: 'declare const c: Credential; c.id;',
    expected: ['credential-management', 'let-const'],
  },
  {
    name: 'a static API member accessed on an instance is ignored',
    code: 'declare const s: AbortSignal; s.any;',
    expected: ['let-const'],
  },
  {
    name: 'a static builtin member',
    code: 'Array.from([]);',
    expected: ['array', 'array-from'],
  },
  {
    name: 'a static builtin member accessed on an instance is ignored',
    code: 'const a: number[] = []; a.from;',
    expected: ['let-const'],
  },
  {
    name: 'an instance builtin member accessed statically is ignored',
    code: 'Array.flat;',
    expected: ['array'],
  },
  {
    name: 'calling Symbol',
    code: 'Symbol("v");',
    expected: ['symbol'],
  },
  {
    name: 'a well-known Symbol static member',
    code: 'Symbol.asyncIterator;',
    expected: ['async-iterators', 'symbol'],
  },
  {
    name: 'an instance member on a Function-typed value',
    code: 'declare const f: Function; f.bind(null);',
    expected: ['functions', 'let-const'],
  },
  {
    name: 'Function.prototype.length on a Function-typed value',
    code: 'declare const f: Function; f.length;',
    expected: ['functions', 'let-const'],
  },
  {
    name: 'Function.prototype.call on a function value',
    code: 'declare const f: () => void; f.call(null);',
    expected: ['functions', 'let-const'],
  },
  {
    name: 'Function.prototype.call on a class',
    code: 'class A {} A.call;',
    expected: ['class-syntax', 'functions'],
  },
  {
    name: 'Function.prototype.bind accessed on Function',
    code: 'Function.bind;',
    expected: ['functions'],
  },
  {
    name: 'a non-function member on a function value is ignored',
    code: 'declare const f: () => void; f.foo;',
    expected: ['let-const'],
  },
  {
    name: 'an abstract class declaration',
    code: 'abstract class A {}',
    expected: ['class-syntax'],
  },
];

const guardCases: Array<{ name: string; code: string; expected: string[] }> = [
  {
    name: 'a member access guard',
    code: 'if (globalThis.fetch) { fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'an optional member access guard',
    code: 'if (globalThis?.fetch) { fetch("/x"); }',
    expected: ['globalthis', 'object-object'],
  },
  {
    name: 'an `in` guard',
    code: 'if ("fetch" in globalThis) { fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'an `in` guard with single quotes',
    code: "if ('fetch' in globalThis) { fetch('/x'); }",
    expected: ['globalthis'],
  },
  {
    name: 'an Object.hasOwn guard',
    code: 'if (Object.hasOwn(globalThis, "fetch")) { fetch("/x"); }',
    expected: ['globalthis', 'object-object'],
  },
  {
    name: 'a hasOwnProperty.call guard',
    code: 'if (Object.prototype.hasOwnProperty.call(globalThis, "fetch")) { fetch("/x"); }',
    expected: ['globalthis', 'object-object'],
  },
  {
    name: 'a hasOwnProperty.apply guard',
    code: 'if (Object.prototype.hasOwnProperty.apply(globalThis, ["fetch"])) { fetch("/x"); }',
    expected: ['globalthis', 'object-object'],
  },
  {
    name: 'a typeof function guard',
    code: 'if (typeof globalThis.fetch === "function") { fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'a typeof function guard with single quotes',
    code: "if (typeof globalThis.fetch === 'function') { fetch('/x'); }",
    expected: ['globalthis'],
  },
  {
    name: 'a typeof not undefined guard',
    code: 'if (typeof globalThis.fetch !== "undefined") { fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'a typeof function guard on a global',
    code: 'if (typeof fetch === "function") { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'a typeof not undefined guard on a global',
    code: 'if (typeof fetch !== "undefined") { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'a reversed typeof guard on a global',
    code: 'if ("undefined" !== typeof fetch) { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'a typeof guard on a global on the left of &&',
    code: 'typeof fetch !== "undefined" && fetch("/x");',
    expected: [],
  },
  {
    name: 'an early exit on a typeof undefined check on a global',
    code: 'if (typeof fetch === "undefined") throw 0; fetch("/x");',
    expected: [],
  },
  {
    name: 'a typeof undefined check on a global',
    code: 'if (typeof fetch === "undefined") { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a negated typeof guard on a global',
    code: 'if (!(typeof fetch === "function")) { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a typeof guard on a global compared to another type',
    code: 'if (typeof fetch === "string") { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a typeof guard on a different global',
    code: 'if (typeof other !== "undefined") { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a typeof guard on a member of a global',
    code: 'if (typeof fetch.x !== "undefined") { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a typeof less than "u" guard',
    code: 'if (typeof fetch < "u") { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'a typeof less than template "u" guard',
    code: 'if (typeof fetch < `u`) { fetch("/x"); }',
    expected: ['template-literals'],
  },
  {
    name: 'a reversed typeof less than "u" guard',
    code: 'if ("u" > typeof fetch) { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'a typeof less than "u" guard on globalThis',
    code: 'if (typeof globalThis.fetch < "u") { fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'an early exit on a typeof greater than "u" check',
    code: 'if (typeof fetch > "u") throw 0; fetch("/x");',
    expected: [],
  },
  {
    name: 'a template string typeof function guard',
    code: 'if (typeof fetch === `function`) { fetch("/x"); }',
    expected: ['template-literals'],
  },
  {
    name: 'a typeof greater than "u" check',
    code: 'if (typeof fetch > "u") { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a reversed typeof greater than "u" check',
    code: 'if ("u" < typeof fetch) { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a typeof less than another string',
    code: 'if (typeof fetch < "t") { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a typeof less than or equal to "u" check',
    code: 'if (typeof fetch <= "u") { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a typeof less than a template string with a substitution',
    code: 'if (typeof fetch < `u${a}`) { fetch("/x"); }',
    expected: ['fetch', 'template-literals'],
  },
  {
    name: 'a window guard',
    code: 'if (window.fetch) { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'a self guard',
    code: 'if (self.fetch) { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'a guard combined with &&',
    code: 'if (a && globalThis.fetch) { fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'a guard on the left of &&',
    code: 'globalThis.fetch && fetch("/x");',
    expected: ['globalthis'],
  },
  {
    name: 'a guard on the left of && in a condition',
    code: 'if ("fetch" in globalThis && fetch) {}',
    expected: ['globalthis'],
  },
  {
    name: 'a nested guarded usage',
    code: 'if (globalThis.fetch) { if (a) { fetch("/x"); } }',
    expected: ['globalthis'],
  },
  {
    name: 'a negated guard',
    code: 'if (!globalThis.fetch) { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a typeof undefined check',
    code: 'if (typeof globalThis.fetch === "undefined") { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a negated typeof guard',
    code: 'if (!(typeof globalThis.fetch === "function")) { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a guard combined with ||',
    code: 'if (a || globalThis.fetch) { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a guard on the right of &&',
    code: 'fetch && globalThis.fetch;',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a usage in the else branch',
    code: 'if (globalThis.fetch) {} else { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a usage after the guarded block',
    code: 'if (globalThis.fetch) {} fetch("/x");',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'an early exit on a negated `in` guard',
    code: 'if (!("fetch" in globalThis)) throw 0; fetch("/x");',
    expected: ['globalthis'],
  },
  {
    name: 'an early exit on a negated member access guard in a block',
    code: 'if (!globalThis.fetch) { throw 0; } fetch("/x");',
    expected: ['globalthis'],
  },
  {
    name: 'an early exit on a typeof undefined check',
    code: 'if (typeof globalThis.fetch === "undefined") throw 0; fetch("/x");',
    expected: ['globalthis'],
  },
  {
    name: 'an early exit on a typeof not function check',
    code: 'if (typeof globalThis.fetch !== "function") throw 0; fetch("/x");',
    expected: ['globalthis'],
  },
  {
    name: 'an early exit on negated guards combined with ||',
    code: 'if (a || !globalThis.fetch) throw 0; fetch("/x");',
    expected: ['globalthis'],
  },
  {
    name: 'an early continue in a loop',
    code: 'for (;;) { if (!globalThis.fetch) continue; fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'an early return in a nested block',
    code: 'function f() { if (!globalThis.fetch) return; if (a) { fetch("/x"); } }',
    expected: ['globalthis'],
  },
  {
    name: 'an early break in a switch case',
    code: 'switch (a) { case 1: if (!globalThis.fetch) break; fetch("/x"); }',
    expected: ['globalthis'],
  },
  {
    name: 'an early exit on a non-negated guard',
    code: 'if (globalThis.fetch) throw 0; fetch("/x");',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'an early exit on negated guards combined with &&',
    code: 'if (a && !globalThis.fetch) throw 0; fetch("/x");',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a negated guard that does not always exit',
    code: 'if (!globalThis.fetch) { if (a) throw 0; } fetch("/x");',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a negated guard with an else branch',
    code: 'if (!globalThis.fetch) throw 0; else {} fetch("/x");',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a usage before an early exit',
    code: 'fetch("/x"); if (!globalThis.fetch) throw 0;',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'an early exit in an inner block',
    code: 'if (a) { if (!globalThis.fetch) throw 0; } fetch("/x");',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a guard on a non-global object',
    code: 'if (a.fetch) { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a guard for a different name',
    code: 'if ("other" in globalThis) { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a property access on a guard',
    code: 'if (window.fetch.length) { fetch("/x"); }',
    expected: [],
  },
  {
    name: 'an optional property access on a guard',
    code: 'if (window.fetch?.length) { fetch("/x"); }',
    expected: ['object-object'],
  },
  {
    name: 'a guard as a computed property',
    code: 'if (a[window.fetch]) { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a guard in a sequence',
    code: 'if (window.fetch, a) { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a guard in an array',
    code: 'if ([window.fetch]) { fetch("/x"); }',
    expected: ['fetch'],
  },
  {
    name: 'a guard in an arrow function',
    code: 'if (() => window.fetch) { fetch("/x"); }',
    expected: ['fetch', 'functions'],
  },
  {
    name: 'a guard in a template string',
    code: 'if (`${window.fetch}`) { fetch("/x"); }',
    expected: ['fetch', 'template-literals'],
  },
  {
    name: 'a comparison instead of `in`',
    code: 'if ("fetch" === globalThis) { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'an unquoted `in` operand',
    code: 'if (fetch in globalThis) { fetch("/x"); }',
    expected: ['fetch', 'globalthis'],
  },
  {
    name: 'a computed Object.hasOwn name',
    code: 'if (Object.hasOwn(globalThis, f("fetch"))) { fetch("/x"); }',
    expected: ['fetch', 'globalthis', 'object-object'],
  },
];

const typedGuardCases: Array<{
  name: string;
  code: string;
  expected: string[];
}> = [
  {
    name: 'a member expression truthy guard',
    code: 'const s = "x"; if (s.replaceAll) { s.replaceAll("a", "b"); }',
    expected: ['let-const'],
  },
  {
    name: 'a prototype member expression guard',
    code: 'const s = "x"; if (String.prototype.replaceAll) { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'strings'],
  },
  {
    name: 'a member expression guard on the left of &&',
    code: 'const s = "x"; s.replaceAll && s.replaceAll("a", "b");',
    expected: ['let-const'],
  },
  {
    name: 'a member expression check on the right of &&',
    code: 'const s = "x"; a && s.replaceAll;',
    expected: ['let-const'],
  },
  {
    name: 'a member expression call on the right of &&',
    code: 'const s = "x"; a && s.replaceAll("a", "b");',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a member expression guard combined with &&',
    code: 'const s = "x"; if (a && s.replaceAll) { s.replaceAll("a", "b"); }',
    expected: ['let-const'],
  },
  {
    name: 'an optional member expression call',
    code: 'const s = "x"; s.replaceAll?.("a", "b");',
    expected: ['let-const', 'object-object'],
  },
  {
    name: 'a member expression with an optional receiver',
    code: 'const s = "x"; s?.replaceAll("a", "b");',
    expected: ['let-const', 'object-object', 'string-replaceall'],
  },
  {
    name: 'an optional member access on a feature member',
    code: 'navigator.clipboard?.writeText("x");',
    expected: ['navigator', 'object-object'],
  },
  {
    name: 'an optional computed access on a feature member',
    code: 'navigator.clipboard?.["writeText"]("x");',
    expected: ['navigator', 'object-object'],
  },
  {
    name: 'an optional member access on a nested feature member',
    code: 'window.navigator.clipboard?.writeText("x");',
    expected: ['navigator', 'object-object', 'window'],
  },
  {
    name: 'a bare Window member global',
    code: 'navigation.currentEntry?.key;',
    expected: ['navigation', 'object-object'],
  },
  {
    name: 'a guarded bare Window member global',
    code: 'if ("navigation" in window) { navigation.currentEntry?.key; }',
    expected: ['object-object', 'window'],
  },
  {
    name: 'a local shadowing a Window member',
    code: 'const navigation = 1; navigation;',
    expected: ['let-const'],
  },
  {
    name: 'a non-optional member access on a feature member',
    code: 'navigator.clipboard.writeText("x");',
    expected: ['async-clipboard', 'navigator'],
  },
  {
    name: 'an optional member access on a prototype member',
    code: 'const s = "x"; s.replaceAll?.length;',
    expected: ['functions', 'let-const', 'object-object'],
  },
  {
    name: 'a negated member expression guard',
    code: 'const s = "x"; if (!s.replaceAll) { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a member expression guard combined with ||',
    code: 'const s = "x"; if (a || s.replaceAll) { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a usage in the else branch of a member expression guard',
    code: 'const s = "x"; if (s.replaceAll) {} else { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a typeof function member expression guard',
    code: 'const s = "x"; if (typeof s.replaceAll === "function") { s.replaceAll("a", "b"); }',
    expected: ['let-const'],
  },
  {
    name: 'a reversed typeof function member expression guard',
    code: 'const s = "x"; if ("function" === typeof s.replaceAll) { s.replaceAll("a", "b"); }',
    expected: ['let-const'],
  },
  {
    name: 'a typeof not undefined member expression guard',
    code: 'const s = "x"; if (typeof s.replaceAll !== "undefined") { s.replaceAll("a", "b"); }',
    expected: ['let-const'],
  },
  {
    name: 'a typeof prototype member expression guard',
    code: 'const s = "x"; if (typeof String.prototype.replaceAll === "function") { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'strings'],
  },
  {
    name: 'a typeof member expression guard combined with &&',
    code: 'const s = "x"; if (a && typeof s.replaceAll === "function") { s.replaceAll("a", "b"); }',
    expected: ['let-const'],
  },
  {
    name: 'a typeof member expression guard on the left of &&',
    code: 'const s = "x"; typeof s.replaceAll === "function" && s.replaceAll("a", "b");',
    expected: ['let-const'],
  },
  {
    name: 'a typeof undefined member expression check',
    code: 'const s = "x"; if (typeof s.replaceAll === "undefined") { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a negated typeof member expression guard',
    code: 'const s = "x"; if (!(typeof s.replaceAll === "function")) { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a typeof member expression compared to another type',
    code: 'const s = "x"; if (typeof s.replaceAll === "string") { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a negated check of a member of an unguarded member',
    code: 'if (!navigator.connection.saveData) {}',
    expected: ['navigator', 'network-information'],
  },
  {
    name: 'a check of a member of an unguarded member',
    code: 'if (navigator.connection.saveData) {}',
    expected: ['navigator', 'network-information'],
  },
  {
    name: 'an early exit on a negated member expression guard',
    code: 'const s = "x"; if (!s.replaceAll) throw 0; s.replaceAll("a", "b");',
    expected: ['let-const'],
  },
  {
    name: 'an early exit on a typeof undefined member expression check',
    code: 'const s = "x"; if (typeof s.replaceAll === "undefined") throw 0; s.replaceAll("a", "b");',
    expected: ['let-const'],
  },
  {
    name: 'an early exit on a negated prototype member expression guard',
    code: 'const s = "x"; if (!String.prototype.replaceAll) throw 0; s.replaceAll("a", "b");',
    expected: ['let-const', 'strings'],
  },
  {
    name: 'an early exit on negated member expression guards combined with ||',
    code: 'const s = "x"; if (!s.at || !s.replaceAll) throw 0; s.replaceAll("a", "b"); s.at(0);',
    expected: ['let-const'],
  },
  {
    name: 'an early exit on a non-negated member expression guard',
    code: 'const s = "x"; if (s.replaceAll) throw 0; s.replaceAll("a", "b");',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'an early exit on a negated guard for a different member',
    code: 'const s = "x"; if (!s.at) throw 0; s.replaceAll("a", "b");',
    expected: ['let-const', 'string-replaceall'],
  },
  {
    name: 'a member expression guard for a different member',
    code: 'const s = "x"; if (s.at) { s.replaceAll("a", "b"); }',
    expected: ['let-const', 'string-replaceall'],
  },
];

const cssCases: Array<{ name: string; code: string; expected: string[] }> = [
  {
    name: 'a property',
    code: 'a { accent-color: red; }',
    expected: ['accent-color'],
  },
  {
    name: 'a property keyword',
    code: 'a { display: grid; }',
    expected: ['display', 'grid'],
  },
  {
    name: 'a global keyword',
    code: 'a { margin: revert-layer; }',
    expected: ['cascade-layers', 'margin'],
  },
  {
    name: 'a pseudo-class',
    code: 'a:focus-visible {}',
    expected: ['focus-visible'],
  },
  {
    name: 'a functional pseudo-class',
    code: 'a:has(b) {}',
    expected: ['has'],
  },
  {
    name: 'a functional pseudo-element',
    code: '::view-transition-old(root) {}',
    expected: ['view-transitions'],
  },
  {
    name: 'an at-rule',
    code: '@layer base;',
    expected: ['cascade-layers'],
  },
  {
    name: 'a media feature',
    code: '@media (prefers-color-scheme: dark) {}',
    expected: ['media-queries', 'prefers-color-scheme'],
  },
  {
    name: 'a prefixed range media feature',
    code: '@media (min-device-width: 600px) {}',
    expected: ['device-queries', 'media-queries'],
  },
  {
    name: 'a boolean media feature',
    code: '@media (hover) {}',
    expected: ['interaction', 'media-queries'],
  },
  {
    name: 'a media feature in range syntax',
    code: '@media screen and (device-width > 600px) {}',
    expected: ['device-queries', 'media-queries', 'media-query-range-syntax'],
  },
  {
    name: 'media query range syntax with an equality',
    code: '@media (width = 600px) {}',
    expected: ['media-queries', 'media-query-range-syntax'],
  },
  {
    name: 'a container query with range syntax',
    code: '@container (width > 600px) {}',
    expected: ['container-queries'],
  },
  {
    name: 'a declaration nested in @container',
    code: '.a { @container (width > 1px) { accent-color: red; } }',
    expected: ['accent-color', 'container-queries', 'nesting', 'selectors'],
  },
  {
    name: 'a declaration nested in @layer',
    code: '.a { @layer x { accent-color: red; } }',
    expected: ['accent-color', 'cascade-layers', 'nesting', 'selectors'],
  },
  {
    name: 'a declaration nested in @media',
    code: '.a { @media print { accent-color: red; } }',
    expected: ['accent-color', 'media-queries', 'nesting', 'selectors'],
  },
  {
    name: 'a declaration nested in @scope',
    code: '.a { @scope (.b) { accent-color: red; } }',
    expected: ['accent-color', 'nesting', 'scope', 'selectors'],
  },
  {
    name: 'a declaration nested in @starting-style',
    code: '.a { @starting-style { accent-color: red; } }',
    expected: ['accent-color', 'nesting', 'selectors', 'starting-style'],
  },
  {
    name: 'a declaration nested in @supports',
    code: '.a { @supports (display: grid) { accent-color: red; } }',
    expected: ['accent-color', 'nesting', 'selectors', 'supports'],
  },
  {
    name: 'an at-rule descriptor',
    code: '@font-face { font-display: swap; }',
    expected: ['font-display', 'font-face'],
  },
  {
    name: 'a function',
    code: 'a { color: color-mix(in srgb, red, blue); }',
    expected: ['color', 'color-mix'],
  },
  {
    name: 'identifiers case-insensitively',
    code: 'A { COLOR: currentcolor; transform: TRANSLATEX(1PX); }',
    expected: ['color', 'currentcolor', 'transforms2d'],
  },
  {
    name: 'a function-valued property subfeature',
    code: 'a { animation-timeline: scroll(); }',
    expected: ['scroll-driven-animations'],
  },
  {
    name: 'the shape() function',
    code: 'a { clip-path: shape(from 0 0, line to 10px 10px); }',
    expected: ['clip-path', 'shape-function'],
  },
  {
    name: 'a unit',
    code: 'a { width: 1cap; }',
    expected: ['cap', 'width-height'],
  },
  {
    name: 'a dynamic viewport unit',
    code: 'a { width: 1dvh; }',
    expected: ['viewport-unit-variants', 'width-height'],
  },
  {
    name: 'an uppercase dynamic viewport unit',
    code: 'a { width: 1DVH; }',
    expected: ['viewport-unit-variants', 'width-height'],
  },
  {
    name: 'a custom property',
    code: 'a { --x: 1px; }',
    expected: ['custom-properties'],
  },
  {
    name: 'nesting',
    code: 'a { &:hover {} b {} }',
    expected: ['nesting', 'user-action-pseudos'],
  },
  {
    name: 'a newer unit falling back to an older one',
    code: 'a { height: 100vh; height: 100dvh; }',
    expected: ['viewport-units', 'width-height'],
  },
  {
    name: 'an older unit falling back to a newer one',
    code: 'a { height: 100dvh; height: 100vh; }',
    expected: ['viewport-unit-variants', 'viewport-units', 'width-height'],
  },
  {
    name: 'a newer unit falling back to a value with no features',
    code: 'a { height: 100px; height: 100dvh; }',
    expected: ['width-height'],
  },
  {
    name: 'a newer unit falling back with differently cased properties',
    code: 'a { HEIGHT: 100vh; height: 100dvh; }',
    expected: ['viewport-units', 'width-height'],
  },
  {
    name: 'a newer unit falling back past another declaration',
    code: 'a { height: 100vh; color: red; height: 100dvh; }',
    expected: ['color', 'viewport-units', 'width-height'],
  },
  {
    name: 'a newer unit falling back past a newer one',
    code: 'a { height: 100vh; height: 100svh; height: 100dvh; }',
    expected: ['viewport-units', 'width-height'],
  },
  {
    name: 'a newer unit after a different property',
    code: 'a { width: 100vh; height: 100dvh; }',
    expected: ['viewport-unit-variants', 'viewport-units', 'width-height'],
  },
  {
    name: 'a newer unit after the same property in a different block',
    code: 'a { height: 100vh; } a { height: 100dvh; }',
    expected: ['viewport-unit-variants', 'viewport-units', 'width-height'],
  },
  {
    name: 'a newer unit after the same property in a parent block',
    code: 'a { height: 100vh; b { height: 100dvh; } }',
    expected: [
      'nesting',
      'viewport-unit-variants',
      'viewport-units',
      'width-height',
    ],
  },
  {
    name: 'a newer function falling back to an older value',
    code: 'a { clip-path: none; clip-path: shape(from 0 0, line to 10px 10px); }',
    expected: ['clip-path'],
  },
  {
    name: 'a newer property subfeature falling back to an older value',
    code: 'a { overflow: hidden; overflow: clip; }',
    expected: ['overflow-shorthand'],
  },
  {
    name: 'a unit guarded by @supports',
    code: '@supports (height: 1dvh) { a { height: 1dvh; } }',
    expected: ['supports'],
  },
  {
    name: 'a unit guarded by a different @supports',
    code: '@supports (height: 1cqh) { a { height: 1dvh; } }',
    expected: ['supports', 'viewport-unit-variants'],
  },
  {
    name: 'a unit guarded by @supports with a different property',
    code: '@supports (width: 1dvh) { a { height: 1dvh; } }',
    expected: ['supports'],
  },
  {
    name: 'a unit guarded by @supports with `and`',
    code: '@supports (color: red) and (height: 1dvh) { a { height: 1dvh; } }',
    expected: ['supports'],
  },
  {
    name: 'a unit guarded by @supports in parentheses',
    code: '@supports ((height: 1dvh)) { a { height: 1dvh; } }',
    expected: ['supports'],
  },
  {
    name: 'a unit under @supports with `or`',
    code: '@supports (color: red) or (height: 1dvh) { a { height: 1dvh; } }',
    expected: ['supports', 'viewport-unit-variants', 'width-height'],
  },
  {
    name: 'a unit under @supports with `not`',
    code: '@supports not (height: 1dvh) { a { height: 1dvh; } }',
    expected: ['supports', 'viewport-unit-variants', 'width-height'],
  },
  {
    name: 'a unit only queried by @supports',
    code: '@supports (height: 1dvh) {}',
    expected: ['supports'],
  },
  {
    name: 'a property guarded by @supports',
    code: '@supports (accent-color: red) { a { accent-color: red; } }',
    expected: ['supports'],
  },
  {
    name: 'a selector guarded by @supports selector()',
    code: '@supports selector(:has(a)) { a:has(b) {} }',
    expected: ['supports'],
  },
  {
    name: 'a unit guarded by an outer @supports',
    code: '@supports (height: 1dvh) { @media print { a { height: 1dvh; } } }',
    expected: ['media-queries', 'supports'],
  },
  {
    name: 'a unit guarded by a nested @supports',
    code: 'a { @supports (height: 1dvh) { height: 1dvh; } }',
    expected: ['nesting', 'supports'],
  },
];

describe('detectors', () => {
  it.each(cases)('detects $name', ({ code, expected }) => {
    expect(detect(code, Lang.JavaScript, null)).toEqual(expected);
  });

  it('collects every feature used in a snippet', () => {
    const code = 'const merge = (a, b) => ({ ...a, ...b });';
    expect(detect(code, Lang.JavaScript, null)).toEqual([
      'functions',
      'let-const',
      'spread',
    ]);
  });

  it.each(typedCases)('detects $name with types', ({ code, expected }) => {
    const types = makeTypeContext(code);
    expect(detect(code, Lang.TypeScript, types)).toEqual(expected);
  });

  it.each(guardCases)('handles $name', ({ code, expected }) => {
    expect(detect(code, Lang.JavaScript, null)).toEqual(expected);
  });

  it.each(typedGuardCases)('handles $name with types', ({ code, expected }) => {
    const types = makeTypeContext(code);
    expect(detect(code, Lang.TypeScript, types)).toEqual(expected);
  });

  it.each(typedGuardCases)(
    'handles $name with types in JS',
    ({ code, expected }) => {
      const types = makeTypeContext(code);
      expect(detect(code, Lang.JavaScript, types)).toEqual(expected);
    },
  );

  it.each(cssCases)('detects CSS $name', ({ code, expected }) => {
    expect(detect(code, Lang.Css, null)).toEqual(expected);
  });

  it('does not run JS detectors on CSS', () => {
    expect(detect('a { content: "fetch"; }', Lang.Css, null)).toEqual([
      'content',
    ]);
  });
});
