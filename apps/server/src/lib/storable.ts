/**
 * Postgres can't store these in JSON: a NUL character, or half of an emoji, which is what's left when text
 * is cut in the middle of one.
 */
const UNSTORABLE = /[\0\p{Cs}]/gu;

/** A copy with what Postgres can't store replaced by `�`, in every string of a JSON-like value. */
export function storable<T>(value: T): T {
  if (typeof value === 'string') return value.replace(UNSTORABLE, '\uFFFD') as T;
  if (Array.isArray(value)) return value.map((item) => storable<unknown>(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, storable<unknown>(item)])) as T;
  }
  return value;
}
