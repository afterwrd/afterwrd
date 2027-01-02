// Taking out where a photo or video was taken, from inside its file ("Photo locations" left unticked, main.js). Facebook
// leaves most of this out of its downloads, but not always. The picture itself is never touched or made again: only the
// notes beside it. A file with no location in it comes back exactly as it was, so its fingerprint stays the same.
//   JPEG, PNG, WebP   the GPS part of the camera's notes (EXIF) is blanked, which keeps which way up it goes; the other
//                     kinds of notes (XMP, IPTC, text) go whole if they mention a place, or can't be read here
//   MP4, MOV          the place boxes are blanked, without moving anything else in the file

const ascii = (bytes, at, n) => String.fromCharCode(...bytes.subarray(at, at + n));
/** Whether notes written as text say where: GPS fields, or a place's name. */
const saysWhere = (bytes) => /GPS|geo:|ISO6709|Location|\bCity\b|photoshop:State|Country/i.test(new TextDecoder("latin1").decode(bytes));

/**
 * Blanks the GPS part of EXIF notes (a TIFF: `bytes` from its "II" or "MM"), and any XMP or IPTC kept inside them that
 * says where, in place. Returns whether there was any; null if they can't be read.
 */
function blankGps(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = ascii(bytes, 0, 2) === "II";
  if ((!little && ascii(bytes, 0, 2) !== "MM") || bytes.length < 8) return null;
  const u16 = (at) => view.getUint16(at, little);
  const u32 = (at) => view.getUint32(at, little);
  const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
  const entriesAt = (ifd) => (ifd >= 8 && ifd + 2 <= bytes.length ? Array.from({ length: u16(ifd) }, (_, i) => ifd + 2 + i * 12).filter((e) => e + 12 <= bytes.length) : []);
  // An entry's value, where it's too long to be in the entry itself.
  const valueOf = (e) => {
    const size = (SIZES[u16(e + 2)] ?? 1) * u32(e + 4);
    return size > 4 && u32(e + 8) < bytes.length ? bytes.subarray(u32(e + 8), Math.min(bytes.length, u32(e + 8) + size)) : null;
  };
  let found = false;
  // Notes and GPS parts seen to, by where they are in the file's notes: a made-up file can point at one thousands of times.
  const done = new Set();
  // How much has been looked through: far more than there is, and the file was made to keep the page busy. The notes go whole.
  let looked = 0;
  const tooMuch = (/** @type {number} */ more) => (looked += more) > bytes.length * 4;
  // The first two directories (the picture's, its thumbnail's).
  for (let ifd = u32(4), n = 0; n < 2 && ifd >= 8 && ifd + 2 <= bytes.length; n++) {
    const next = ifd + 2 + u16(ifd) * 12;
    for (const e of entriesAt(ifd)) {
      if (NOTES_IN_EXIF.has(u16(e))) {
        const value = valueOf(e);
        const at = value && `notes ${u32(e + 8)}`;
        if (!value || done.has(at)) continue;
        done.add(at);
        if (tooMuch(value.length)) { bytes.fill(0); return true; }
        if (saysWhere(value) || placeInIptc(value)) { value.fill(0); found = true; }
        continue;
      }
      const gps = u32(e + 8);
      if (u16(e) !== 0x8825 || done.has(`gps ${gps}`)) continue;
      done.add(`gps ${gps}`);
      const entries = entriesAt(gps);
      if (tooMuch(entries.length * 12)) { bytes.fill(0); return true; }
      for (const g of entries) {
        const value = valueOf(g);
        value?.fill(0);
        bytes.fill(0, g, g + 12);
        found = true;
        if (tooMuch(value?.length ?? 0)) { bytes.fill(0); return true; }
      }
    }
    ifd = next + 4 <= bytes.length ? u32(next) : 0;
  }
  return found;
}
const NOTES_IN_EXIF = new Set([0x02bc, 0x83bb, 0x8649]); // XMP, IPTC, Photoshop's

/** Whether IPTC notes, whose fields are numbers rather than names, have one that says where: a place, town, county or country. */
function placeInIptc(bytes) {
  for (let at = bytes.indexOf(0x1c); at >= 0 && at + 2 < bytes.length; at = bytes.indexOf(0x1c, at + 1)) {
    if (bytes[at + 1] === 2 && PLACE_FIELDS.has(bytes[at + 2])) return true;
  }
  return false;
}
const PLACE_FIELDS = new Set([26, 27, 90, 92, 95, 100, 101]);

/** Whether what comes after a picture's end (another picture, or a phone's short film of the moment) may say where. */
const trailerSaysWhere = (bytes) => /Exif\0\0|GPS|ISO6709|\u00a9xyz|loci|gpmd|camm|mebx|ns\.adobe\.com\/xap|8BIM|eXIf|zTXt|iTXt[^\0]{1,79}\0[^\0]|Raw profile type/.test(new TextDecoder("latin1").decode(bytes))
  || (/tEXt|iTXt/.test(new TextDecoder("latin1").decode(bytes)) && saysWhere(bytes)); // (a PNG's words; packed ones above)

/** Parts of a file put together again without those `drop` names. */
const without = (bytes, drop) => {
  const parts = [];
  let at = 0;
  for (const [from, to] of drop) { parts.push(bytes.subarray(at, from)); at = to; }
  parts.push(bytes.subarray(at));
  return parts;
};

// Each kind of file below gives {parts (what it's now made of, or null if nothing had to go), looked (false if some of it
// couldn't be read, so may still say where)}.

function jpeg(bytes) {
  const drop = [];
  let changed = false;
  let looked = bytes[0] === 0xff && bytes[1] === 0xd8;
  // (Notes that can't be read don't stop the rest being looked at: only parts whose ends can't be told do.)
  for (let at = looked ? 2 : bytes.length; at < bytes.length;) {
    if (bytes[at] !== 0xff) { looked = false; break; }
    let mark = at + 1;
    while (bytes[mark] === 0xff) mark++; // (any number of these may come before a marker)
    const marker = bytes[mark];
    if (marker === 0xd9) {
      if (trailerSaysWhere(bytes.subarray(mark + 1))) drop.push([mark + 1, bytes.length]);
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at = mark + 1; continue; } // (nothing comes with these)
    const end = mark + 1 + (bytes[mark + 1] << 8 | bytes[mark + 2]);
    if (!(end >= mark + 3) || end > bytes.length) { looked = false; break; }
    const data = bytes.subarray(mark + 3, end);
    if (marker === 0xe1 && ascii(data, 0, 6) === "Exif\0\0") {
      const was = blankGps(data.subarray(6));
      if (was === null) looked = false;
      changed = Boolean(was) || changed;
    } else if ((WORDS.has(marker) && saysWhere(data)) || (marker === 0xed && placeInIptc(data))) drop.push([at, end]);
    at = marker === 0xda ? afterScan(bytes, end) : end;
  }
  return { parts: changed || drop.length ? without(bytes, drop) : null, looked };
}
// Parts of a JPEG that may hold words: comments, and programs' own notes but for the colours' (e0, e2, ee).
const WORDS = new Set([0xe1, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xeb, 0xec, 0xed, 0xef, 0xfe]);

/** Where the picture's own data, from `at`, gives way to the next marker. */
function afterScan(bytes, at) {
  for (let i = bytes.indexOf(0xff, at); i >= 0; i = bytes.indexOf(0xff, i + 1)) {
    const next = bytes[i + 1];
    if (next !== undefined && next !== 0 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return i;
  }
  return bytes.length;
}

function png(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const drop = [];
  let changed = false;
  let looked = true;
  let ended = false; // past the picture's end, where there may be more notes like these, or anything else (a film, say)
  for (let at = 8; at < bytes.length;) {
    const end = at + 12 <= bytes.length ? at + 12 + view.getUint32(at) : Infinity;
    const kind = ascii(bytes, at + 4, 4);
    if (ended && (end > bytes.length || !PNG_NOTES.has(kind))) {
      if (trailerSaysWhere(bytes.subarray(at))) drop.push([at, bytes.length]);
      break;
    }
    if (end > bytes.length) { looked = false; break; }
    const data = bytes.subarray(at + 8, end - 4);
    if (kind === "eXIf") {
      const was = blankGps(data);
      if (was === null) looked = false;
      else if (was) { view.setUint32(end - 4, crc32(bytes.subarray(at + 4, end - 4))); changed = true; }
    } else if (kind === "zTXt" || ((kind === "iTXt" || kind === "tEXt") && textSaysWhere(kind, data))) drop.push([at, end]);
    at = end;
    if (kind === "IEND") ended = true;
  }
  return { parts: changed || drop.length ? without(bytes, drop) : null, looked };
}

const PNG_NOTES = new Set(["eXIf", "zTXt", "iTXt", "tEXt"]);

/** Whether a PNG's text (its name, a zero, then the words) says where, or is packed so it can't be read here. */
function textSaysWhere(kind, data) {
  const named = data.indexOf(0);
  return (kind === "iTXt" && data[named + 1] !== 0) || /^Raw profile type/i.test(ascii(data, 0, Math.min(data.length, 40))) || saysWhere(data);
}

/** The checksum a PNG keeps with each part. */
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function webp(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let changed = false;
  let looked = true;
  for (let at = 12; at < bytes.length;) {
    const size = at + 8 <= bytes.length ? view.getUint32(at + 4, true) : Infinity;
    if (at + 8 + size > bytes.length) { looked = false; break; }
    const kind = ascii(bytes, at, 4);
    const data = bytes.subarray(at + 8, at + 8 + size);
    if (kind === "EXIF") {
      const was = blankGps(ascii(data, 0, 6) === "Exif\0\0" ? data.subarray(6) : data);
      if (was === null) looked = false;
      changed = Boolean(was) || changed;
    } else if (kind === "XMP " && saysWhere(data)) { data.fill(0x20); changed = true; }
    at += 8 + size + (size % 2);
  }
  return { parts: changed ? [bytes] : null, looked };
}

const HOLDS = new Set(["moov", "udta", "trak", "mdia", "meta", "ilst"]);
function mp4(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let changed = false;
  let looked = true;
  const walk = (from, to, depth) => {
    for (let at = from; at + 8 <= to;) {
      let size = view.getUint32(at);
      let head = 8;
      if (size === 1 && at + 16 <= to) { size = Number(view.getBigUint64(at + 8)); head = 16; }
      if (size === 0) size = to - at;
      if (size < head || at + size > to) { looked = false; return; }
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
  return { parts: changed ? [bytes] : null, looked };
}

const KINDS = { "image/jpeg": jpeg, "image/png": png, "image/webp": webp, "video/mp4": mp4, "video/quicktime": mp4 };

/**
 * `blob` without where it was taken: {blob (the very same one if it didn't say), looked (false for a kind of file this
 * can't look inside, or one with a part it couldn't read)}.
 * @param {Blob} blob @param {string} type
 */
export async function withoutPlace(blob, type) {
  const clean = Object.hasOwn(KINDS, type) ? KINDS[type] : null;
  if (!clean) return { blob, looked: false };
  const bytes = new Uint8Array(await blob.arrayBuffer());
  try {
    const { parts, looked } = clean(bytes);
    return { blob: parts ? new Blob(parts, { type }) : blob, looked };
  } catch { return { blob, looked: false }; }
}
