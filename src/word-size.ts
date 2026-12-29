import { InlineMarkSchema } from "./schema";

/**
 * The size words are given in a `<span style>`, in px as a block's `font-size`
 * takes it (`18`, `18px`). Undefined for what the schema refuses (`1.5em`, `0`).
 */
export function wordSize(value: unknown): number | undefined {
  const read = InlineMarkSchema.shape.fontSize.safeParse(value);
  return read.success ? read.data : undefined;
}
