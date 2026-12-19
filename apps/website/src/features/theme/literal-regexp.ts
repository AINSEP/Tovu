/** Escape text interpolated outside a character class in a RegExp constructor. */
export function escapeRegExpLiteral({ text }: { text: string }): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
