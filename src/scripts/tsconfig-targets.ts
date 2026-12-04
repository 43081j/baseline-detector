// tsconfig `target` values, oldest first, each with the `javascript.*` compat
// paths of the syntax TypeScript only leaves untouched from that target on.
// Output for a target can contain its own syntax and that of every older one.
export const TSCONFIG_TARGETS: [string, string[]][] = [
  ['es3', []],
  ['es5', []],
  [
    'es2015',
    [
      'statements.const',
      'statements.let',
      'statements.for_of',
      'statements.class',
      'statements.generator_function',
      'grammar.binary_numeric_literals',
      'grammar.template_literals',
      'operators.object_initializer.shorthand_property_names',
      'operators.destructuring',
      'operators.spread',
      'functions.arrow_functions',
      'functions.default_parameters',
      'functions.rest_parameters',
    ],
  ],
  ['es2016', ['operators.exponentiation']],
  ['es2017', ['operators.async_function']],
  [
    'es2018',
    [
      'statements.for_await_of',
      'operators.object_initializer.spread_properties',
      'grammar.template_literals.template_literal_revision',
      'regular_expressions.named_capturing_group',
      'builtins.RegExp.dotAll',
    ],
  ],
  ['es2019', ['statements.try_catch.optional_catch_binding']],
  [
    'es2020',
    [
      'operators.nullish_coalescing',
      'operators.optional_chaining',
      'builtins.BigInt',
    ],
  ],
  ['es2021', ['operators.logical_or_assignment', 'grammar.numeric_separators']],
  [
    'es2022',
    [
      'classes.public_class_fields',
      'classes.private_class_fields_in',
      'classes.static.initialization_blocks',
      'builtins.RegExp.hasIndices',
    ],
  ],
  ['es2023', []],
  ['es2024', ['builtins.RegExp.unicodeSets']],
  ['es2025', []],
  ['esnext', ['statements.using', 'statements.await_using']],
];

// tsconfig `target` aliases -> the target they stand for
export const TSCONFIG_TARGET_ALIASES: [string, string][] = [['es6', 'es2015']];
