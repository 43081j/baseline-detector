import { parse, Lang } from '@ast-grep/napi';
import type { Rule, SgNode } from '@ast-grep/napi';
import { rangeOf } from './detection/detector.js';
import type { Range } from './types.js';

export interface EmbeddedSource {
  range: Range;
  code: string;
  lang: Lang;
}

function langAttribute(element: SgNode): string | undefined {
  const startTag = element.find({ rule: { kind: 'start_tag' } });
  if (!startTag) return undefined;
  const attrs = startTag.findAll({ rule: { kind: 'attribute' } });
  for (const attr of attrs) {
    const name = attr.find({ rule: { kind: 'attribute_name' } });
    if (name?.text() !== 'lang') continue;
    return attr.find({ rule: { kind: 'attribute_value' } })?.text();
  }
  return undefined;
}

function scriptLang(element: SgNode): Lang {
  const lang = langAttribute(element);
  if (lang === 'ts') return Lang.TypeScript;
  if (lang === 'tsx') return Lang.Tsx;
  return Lang.JavaScript;
}

// Style blocks in a preprocessor language (e.g. `lang="scss"`) aren't CSS, so
// only those without a lang or with `lang="css"` are analysed.
function isCssStyle(element: SgNode): boolean {
  const lang = langAttribute(element);
  return lang === undefined || lang === 'css';
}

// The value of a `style` attribute
const STYLE_ATTRIBUTE_VALUE: Rule = {
  kind: 'attribute_value',
  inside: {
    kind: 'attribute',
    stopBy: 'end',
    has: { kind: 'attribute_name', regex: '(?i)^style$' },
  },
};

const NAMED_CHARACTER_REFERENCES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
};

// Decodes character references, e.g. `&quot;`. Each is padded with space
// to its original length so ranges still work.
function decodeCharacterReferences(value: string): string {
  return value.replace(
    /&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi,
    (reference, decimal?: string, hex?: string, name?: string) => {
      let decoded: string | undefined;
      if (name !== undefined) {
        decoded = NAMED_CHARACTER_REFERENCES[name];
      } else {
        const codePoint =
          decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
        // within unicode range
        if (codePoint > 0 && codePoint <= 0x10ffff) {
          decoded = String.fromCodePoint(codePoint);
        }
      }
      return decoded === undefined
        ? reference
        : decoded.padEnd(reference.length, ' ');
    },
  );
}

// Extracts the contents of every `<script>` and `<style>` block, and every
// `style` attribute, in an HTML-like document, such as an HTML page, a Vue
// component or a Svelte component.
export function extractEmbedded(source: string): EmbeddedSource[] {
  const root = parse(Lang.Html, source).root();
  const sources: EmbeddedSource[] = [];
  const elements = root.findAll({
    rule: { any: [{ kind: 'script_element' }, { kind: 'style_element' }] },
  });
  for (const element of elements) {
    const rawText = element.find({ rule: { kind: 'raw_text' } });
    if (!rawText) continue;
    const range = rangeOf(rawText);
    if (element.kind() === 'script_element') {
      sources.push({ code: rawText.text(), lang: scriptLang(element), range });
    } else if (isCssStyle(element)) {
      sources.push({ code: rawText.text(), lang: Lang.Css, range });
    }
  }
  // Emit each value as its own CSS source
  for (const value of root.findAll({ rule: STYLE_ATTRIBUTE_VALUE })) {
    sources.push({
      code: `${decodeCharacterReferences(value.text())};`,
      lang: Lang.Css,
      range: rangeOf(value),
    });
  }
  return sources;
}
