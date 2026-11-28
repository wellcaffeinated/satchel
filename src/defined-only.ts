// Optional fields stay absent rather than present-but-undefined, so a parsed or patched entry
// compares equal to the one written. Shared by store/ and index/.

export type DefinedOnly<T> = { [K in keyof T]?: Exclude<T[K], undefined> }

/** The entries of `value` that are set. */
export function definedOnly<T extends object>(value: T): DefinedOnly<T> {
  // Object.fromEntries loses the key types; the filter is what makes the narrower type true.
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as DefinedOnly<T>
}
