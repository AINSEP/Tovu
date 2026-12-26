# Draft release note

Archive export now uses the `js-tokens` JavaScript tokenizer when scanning source code for secrets. This helps the scanner distinguish string literals from surrounding code and avoid flagging ordinary source text while still detecting credential-shaped values.
