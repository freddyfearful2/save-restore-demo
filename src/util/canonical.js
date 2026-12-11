// Canonical JSON: object keys sorted recursively, so equal content always produces equal text
// (and therefore equal hashes) no matter how the author ordered keys or formatted whitespace.

export function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (value[k] !== undefined) out[k] = canonicalize(value[k]);
    }
    return out;
  }
  return value;
}

/** Canonical JSON text. `pretty` is used for stored data files so they stay human-readable. */
export function canonicalJSON(value, pretty = false) {
  return JSON.stringify(canonicalize(value), null, pretty ? 2 : undefined);
}

export function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export const shortHash = (h) => (h ? h.slice(0, 10) : '—');
