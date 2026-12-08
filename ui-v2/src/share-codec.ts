/**
 * 分享链接编解码：字节 / JSON ↔ 压缩令牌。零运行时依赖。
 *
 * 令牌格式（按前缀区分）：
 *   - `z` + base64url(deflate-raw(UTF-8(JSON)))  —— 旧版 JSON 载荷 + 压缩
 *   - `j` + base64url(UTF-8(JSON))               —— 旧版 JSON 载荷未压缩回退
 *   - `b` + base64url(deflate-raw(bytes))        —— 新版二进制载荷 + 压缩
 *   - `x` + base64url(bytes)                      —— 直接编码二进制载荷
 * 无前缀 / 未知前缀按 base64url 原始字节解析（JSON 场景下即原始 JSON），做前向兼容。
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

function toB64Url(bytes: Uint8Array): string {
  // 分块拼二进制串，避免超大数组展开导致调用栈溢出。
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64Url(s: string): Uint8Array<ArrayBuffer> {
  const normalized = s.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  const padded = pad === 0 ? normalized : normalized + '='.repeat(4 - pad);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length) as Uint8Array<ArrayBuffer>;
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

/** deflate-raw 压缩；不可用或失败时返回 null，调用方走原始回退。 */
async function deflate(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    if (typeof CompressionStream === 'undefined') return null;
    const cs = new CompressionStream('deflate-raw');
    const stream = new Blob([toArrayBuffer(bytes)]).stream().pipeThrough(cs);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** deflate-raw 解压；环境不支持时抛清晰错误。 */
async function inflate(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前环境不支持解压分享链接');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([toArrayBuffer(bytes)]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function packJson(value: unknown): Promise<string> {
  const bytes = enc.encode(JSON.stringify(value));
  const packed = await deflate(bytes);
  return packed ? 'z' + toB64Url(packed) : 'j' + toB64Url(bytes);
}

export async function unpackJson(token: string): Promise<unknown> {
  const prefix = token.charAt(0);
  const body = prefix === 'z' || prefix === 'j' ? token.slice(1) : token;
  const bytes = prefix === 'z' ? await inflate(fromB64Url(body)) : fromB64Url(body);
  const text = dec.decode(bytes);
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`分享链接解析失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function packBinary(bytes: Uint8Array): Promise<string> {
  const packed = await deflate(bytes);
  return packed && packed.length < bytes.length
    ? 'b' + toB64Url(packed)
    : 'x' + toB64Url(bytes);
}

export async function unpackBinary(token: string): Promise<Uint8Array> {
  const prefix = token.charAt(0);
  if (prefix === 'b') return inflate(fromB64Url(token.slice(1)));
  if (prefix === 'x') return fromB64Url(token.slice(1));
  throw new Error('不是二进制分享链接');
}
