const maxThumbnailLength = 4 * 1024 * 1024;
const thumbnailUrl = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function base64Value(ch) {
  return base64Alphabet.indexOf(ch);
}

function decodeBase64Prefix(encoded, maxBytes) {
  const bytes = [];
  for (let i = 0; i < encoded.length && bytes.length < maxBytes; i += 4) {
    const a = base64Value(encoded[i]);
    const b = base64Value(encoded[i + 1]);
    const c = encoded[i + 2] === '=' ? -1 : base64Value(encoded[i + 2]);
    const d = encoded[i + 3] === '=' ? -1 : base64Value(encoded[i + 3]);
    if (a < 0 || b < 0 || (encoded[i + 2] !== '=' && c < 0) || (encoded[i + 3] !== '=' && d < 0))
      return null;
    bytes.push((a << 2) | (b >> 4));
    if (c >= 0 && bytes.length < maxBytes) bytes.push(((b & 0x0f) << 4) | (c >> 2));
    if (d >= 0 && bytes.length < maxBytes) bytes.push(((c & 0x03) << 6) | d);
  }
  return bytes;
}

function hasCanonicalBase64Padding(encoded) {
  if (!encoded.length || encoded.length % 4 !== 0) return false;
  if (encoded.endsWith('==')) {
    const v = base64Value(encoded[encoded.length - 3]);
    return v >= 0 && (v & 0x0f) === 0;
  }
  if (encoded.endsWith('=')) {
    const v = base64Value(encoded[encoded.length - 2]);
    return v >= 0 && (v & 0x03) === 0;
  }
  return true;
}

function hasValidSignature(mime, bytes) {
  if (!bytes) return false;
  if (mime === 'png') {
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    return bytes.length >= 8 && sig.every((b, i) => bytes[i] === b);
  }
  if (mime === 'jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'webp') {
    const riff = [0x52, 0x49, 0x46, 0x46];
    const webp = [0x57, 0x45, 0x42, 0x50];
    return bytes.length >= 12 && riff.every((b, i) => bytes[i] === b) && webp.every((b, i) => bytes[8 + i] === b);
  }
  return false;
}

export function safeThumbnailDataUrl(value) {
  if (typeof value !== 'string' || value.length > maxThumbnailLength) return '';
  const match = thumbnailUrl.exec(value);
  if (!match) return '';
  const [, mime, encoded] = match;
  if (!hasCanonicalBase64Padding(encoded)) return '';
  const prefix = decodeBase64Prefix(encoded, 12);
  return hasValidSignature(mime, prefix) ? value : '';
}
