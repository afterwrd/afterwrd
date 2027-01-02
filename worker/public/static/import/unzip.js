// Taking files out of a zip, never more of one than it may be: a small zip can hold a file that unpacks to fill a phone's
// memory. What a zip says of a file's size is checked first, and what really comes out is counted as it comes.
export const MAX_TEXT = 200 * 1024 * 1024; // one file of posts, comments or the like
export const MAX_TEXTS = 800 * 1024 * 1024; // all of them together

const tooBig = (name) => new Error(`This download has a file that's too big to open here (${name}).`);

/** @param {any} entry a zip.js entry @param {number} most @param {string} [type] @returns {Promise<Blob>} */
export async function unzipped(entry, most, type = "") {
  if (entry.uncompressedSize > most) throw tooBig(entry.filename);
  const chunks = [];
  let size = 0;
  await entry.getData(new WritableStream({
    write(chunk) {
      size += chunk.length;
      if (size > most) throw tooBig(entry.filename);
      chunks.push(chunk);
    },
  }));
  return new Blob(chunks, { type });
}

/** The first `n` bytes of a file in a zip, unpacking no more than it must. */
export async function unzippedStart(entry, n) {
  const chunks = [];
  let size = 0;
  const enough = new Error("enough");
  await entry.getData(new WritableStream({
    write(chunk) {
      chunks.push(chunk.slice(0, n - size));
      size += chunk.length;
      if (size >= n) throw enough;
    },
  })).catch((error) => { if (size < n) throw error; });
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** Reads text files one after another, up to MAX_TEXTS in all. @returns {(blob: Blob, name: string) => Promise<string>} */
export function textReader() {
  let read = 0;
  return async (blob, name) => {
    read += blob.size;
    if (blob.size > MAX_TEXT || read > MAX_TEXTS) throw tooBig(name);
    return blob.text();
  };
}
