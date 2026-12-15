import type { TypeScriptContext } from './typescript.js';

export interface DetectOptions {
  cwd?: string;
  typescriptContext?: TypeScriptContext;
}

export interface DetectSourceOptions {
  fileName?: string;
  typescriptContext?: TypeScriptContext;
}

// high = widely available, low = newly available, false = limited availability
export type BaselineStatus = 'high' | 'low' | false;

export interface BaselineTarget {
  status: BaselineStatus;
  // The features that determined the status: every limited availability
  // feature when `status` is false, every newly available feature when it is
  // 'low', empty when it is 'high'
  reasons: string[];
}

export type Range = [number, number];

export interface Feature {
  id: string;
  ranges: Set<Range>;
}

export type FeatureMap = Map<string, Set<Feature>>;

// Languages parsed as HTML
export type HtmlLang = 'html' | 'vue' | 'svelte';

// Note that `js` means ts, js, tsx, jsx
export type DetectorLang = 'js' | 'css' | HtmlLang;

export interface HtmlLookups {
  // element name -> feature id
  elements: Map<string, string>;
  // element name -> attribute name -> feature id
  elementAttributes: Map<string, Map<string, string>>;
  // attribute valid on any element -> feature id
  globalAttributes: Map<string, string>;
}

export interface JsLookups {
  // global name -> feature id
  globals: Map<string, string>;
  // type name -> instance member name -> feature id
  members: Map<string, Map<string, string>>;
  // type name -> static member name -> feature id
  statics: Map<string, Map<string, string>>;
}

export interface CssLookups {
  // property name -> feature id
  properties: Map<string, string>;
  // property name -> value keyword -> feature id
  propertyKeywords: Map<string, Map<string, string>>;
  // keyword valid in any property -> feature id
  globalKeywords: Map<string, string>;
  // pseudo-class or pseudo-element name -> feature id
  selectors: Map<string, string>;
  // at-rule name -> feature id
  atRules: Map<string, string>;
  // at-rule name -> descriptor or media/container feature name -> feature id
  atRuleDescriptors: Map<string, Map<string, string>>;
  // function name -> feature id
  functions: Map<string, string>;
  // unit -> feature id
  units: Map<string, string>;
}
