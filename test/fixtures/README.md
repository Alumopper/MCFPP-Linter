# MCFPP corpus fixtures

`manifest.json` lists compact valid and invalid samples, with source evidence and formatting-sensitive fragments. The valid samples follow the current ANTLR grammar and patterns in the cited compiler and language-support examples. They have not been compiled here, so full syntactic and semantic correctness still needs compiler validation.

The invalid samples only exercise an unterminated string or delimiter. Their `expectedRuleIds` are the intended linter diagnostics, not parser error names. This corpus does not claim semantic validation.

Coverage includes `var`/`const`/`external`, functions, concrete and abstract data templates, enums, generic/type parameters and arguments, raw commands and interpolation, comments, triple-quoted strings, NBT values and arrays, relative coordinates, arithmetic slash handling, and `#if`/`#elif`/`#else`/`#endif` version branches.

The version branch fixture follows the real `08_version_branches.mcfpp` scenario. The compiler's `VersionPreprocessor.process(source, targetVersion)` runs before ANTLR and blanks directives and inactive branches while preserving source offsets. The language-support shared preprocessor mirrors that behavior and exposes directive/inactive ranges. Preserve the full directive block unchanged in printer checks; parser validation applies to the preprocessed active branch.
