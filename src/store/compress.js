// gzip via the standard CompressionStream API (browsers and Node >= 18 both have it).

async function pipe(bytes, stream) {
  const out = await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer();
  return new Uint8Array(out);
}

/** gzip a string -> Uint8Array */
export const gzip = (text) => pipe(new TextEncoder().encode(text), new CompressionStream('gzip'));

/** gunzip Uint8Array -> string */
export async function gunzip(bytes) {
  return new TextDecoder().decode(await pipe(bytes, new DecompressionStream('gzip')));
}

export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
