// Taking out where a photo or video was taken, from inside its file ("Photo locations" left unticked, main.js). Facebook
// leaves most of this out of its downloads, but not always. The picture itself is never touched or made again: only the
// notes beside it. A file with no location in it comes back exactly as it was, so its fingerprint stays the same.
//   JPEG, PNG, WebP   the GPS part of the camera's notes (EXIF) is blanked, which keeps which way up it goes; the other
//                     kinds of notes (XMP, text) go whole if they mention a place
//   MP4, MOV          the place boxes are blanked, without moving anything else in the file

const ascii = (bytes, at, n) => String.fromCharCode(...bytes.subarray(at, at + n));
/** Whether notes written as text say where: GPS fields, or a place's name. */
const saysWhere = (bytes) => /GPS|geo:|ISO6709|Location|\bCity\b|photoshop:State|Country/i.test(new TextDecoder("latin1").decode(bytes));

/** Blanks the GPS part of EXIF notes (a TIFF: `bytes` from its "II" or "MM"), in place; returns whether there was one. */
function blankGps(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = ascii(bytes, 0, 2) === "II";
  if ((!little && ascii(bytes, 0, 2) !== "MM") || bytes.length < 8) return false;
  const u16 = (at) => view.getUint16(at, little);
  const u32 = (at) => view.getUint32(at, little);
  const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
  const entriesAt = (ifd) => (ifd >= 8 && ifd + 2 <= bytes.length ? Array.from({ length: u16(ifd) }, (_, i) => ifd + 2 + i * 12).filter((e) => e + 12 <= bytes.length) : []);
  let found = false;
  // The first two directories (the picture's, its thumbnail's).
  for (let ifd = u32(4), n = 0; n < 2 && ifd >= 8 && ifd + 2 <= bytes.length; n++) {
    const next = ifd + 2 + u16(ifd) * 12;
    for (const e of entriesAt(ifd)) {
      if (u16(e) !== 0x8825) continue;
      const gps = u32(e + 8);
      for (const g of entriesAt(gps)) {
        const size = (SIZES[u16(g + 2)] ?? 1) * u32(g + 4);
        if (size > 4 && u32(g + 8) < bytes.length) bytes.fill(0, u32(g + 8), Math.min(bytes.length, u32(g + 8) + size));
        bytes.fill(0, g, g + 12);
        found = true;
      }
    }
    ifd = next + 4 <= bytes.length ? u32(next) : 0;
  }
  return found;
}

/** Parts of a file put together again without those `drop` names. */
const without = (bytes, drop) => {
  const parts = [];
  let at = 0;
  for (const [from, to] of drop) { parts.push(bytes.subarray(at, from)); at = to; }
  parts.push(bytes.subarray(at));
  return parts;
};

function jpeg(bytes) {
  const drop = [];
  let changed = false;
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda;) {
    const end = at + 2 + (bytes[at + 2] << 8 | bytes[at + 3]);
    const marker = bytes[at + 1];
    if (end > bytes.length || end < at + 4) break;
    if (marker === 0xe1 && ascii(bytes, at + 4, 6) === "Exif\0\0") changed = blankGps(bytes.subarray(at + 10, end)) || changed;
    else if ((marker === 0xe1 || marker === 0xed || marker === 0xfe) && saysWhere(bytes.subarray(at + 4, end))) drop.push([at, end]);
    at = end;
  }
  return changed || drop.length ? without(bytes, drop) : null;
}

function png(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const drop = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const end = at + 12 + view.getUint32(at);
    const kind = ascii(bytes, at + 4, 4);
    if (end > bytes.length) break;
    // (Its checksum would have to be worked out again, and a PNG has no way up to lose: the notes go whole. Packed text can't be read here.)
    if (kind === "eXIf" ? blankGps(bytes.slice(at + 8, end - 4)) : kind === "zTXt" || ((kind === "iTXt" || kind === "tEXt") && saysWhere(bytes.subarray(at + 8, end - 4)))) drop.push([at, end]);
    at = end;
  }
  return drop.length ? without(bytes, drop) : null;
}

function webp(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let changed = false;
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true);
    const kind = ascii(bytes, at, 4);
    const data = bytes.subarray(at + 8, Math.min(bytes.length, at + 8 + size));
    if (kind === "EXIF") changed = blankGps(ascii(data, 0, 6) === "Exif\0\0" ? data.subarray(6) : data) || changed;
    else if (kind === "XMP " && saysWhere(data)) { data.fill(0x20); changed = true; }
    at += 8 + size + (size % 2);
  }
  return changed ? [bytes] : null;
}

const HOLDS = new Set(["moov", "udta", "trak", "mdia", "meta", "ilst"]);
function mp4(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let changed = false;
  const walk = (from, to, depth) => {
    for (let at = from; at + 8 <= to;) {
      let size = view.getUint32(at);
      let head = 8;
      if (size === 1 && at + 16 <= to) { size = Number(view.getBigUint64(at + 8)); head = 16; }
      if (size === 0) size = to - at;
      if (size < head || at + size > to) return;
      const kind = ascii(bytes, at + 4, 4);
      const data = bytes.subarray(at + head, at + size);
      if (kind === "\xa9xyz" || kind === "loci" || (kind === "XMP_" && saysWhere(data))) {
        bytes.set([0x66, 0x72, 0x65, 0x65], at + 4); // "free": a box players skip
        data.fill(0);
        changed = true;
      } else if (kind === "data" && /^[+-]\d+(\.\d+)?[+-]\d+(\.\d+)?/.test(ascii(data, 8, Math.min(40, Math.max(0, data.length - 8))))) {
        data.fill(0x20, 8); // Apple's own "location" note: a place written as +51.5-000.1/
        changed = true;
      } else if (HOLDS.has(kind) && depth < 8) {
        // "meta" has four bytes before its boxes in MP4, and none in MOV.
        walk(at + head + (kind === "meta" && ascii(data, 4, 4) !== "hdlr" ? 4 : 0), at + size, depth + 1);
      } else if (depth && ascii(bytes, at + 4, 1) === "\0" && depth < 8) walk(at + head, at + size, depth + 1); // ilst's numbered notes
      at += size;
    }
  };
  walk(0, bytes.length, 0);
  return changed ? [bytes] : null;
}

const KINDS = { "image/jpeg": jpeg, "image/png": png, "image/webp": webp, "video/mp4": mp4, "video/quicktime": mp4 };

/**
 * `blob` without where it was taken: {blob (the very same one if it didn't say), looked (false for a kind of file this
 * can't look inside)}.
 * @param {Blob} blob @param {string} type
 */
export async function withoutPlace(blob, type) {
  const clean = Object.hasOwn(KINDS, type) ? KINDS[type] : null;
  if (!clean) return { blob, looked: false };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let parts;
  try { parts = clean(bytes); } catch { return { blob, looked: false }; }
  return { blob: parts ? new Blob(parts, { type }) : blob, looked: true };
}
