// A QR code of a short text (an invite's link: Add a friend), made here rather than by a library or a service, so nobody
// else sees the link. Byte mode, error correction M, the sizes up to 213 characters (ISO/IEC 18004, versions 1 to 10).

/** For each version: error-correction bytes a block, then the blocks as [how many, data bytes in each]. */
const VERSIONS = [[10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]], [16, [[4, 27]]],
  [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]]];
/** Where each version's small alignment squares are centred, along both sides. */
const ALIGNED = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

// Arithmetic in GF(256), for the error correction.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 128 ? 0x11d : 0);
}
/** @param {number} a @param {number} b */
const times = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** The error-correction bytes for one block. @param {number[]} data @param {number} count */
function correction(data, count) {
  let by = [1];
  for (let i = 0; i < count; i++) {
    const next = [...by, 0];
    by.forEach((c, j) => { next[j + 1] ^= times(c, EXP[i]); });
    by = next;
  }
  const left = [...data, ...Array(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const lead = left[i];
    by.forEach((c, j) => { left[i + j] ^= times(c, lead); });
  }
  return left.slice(data.length);
}

/** A number followed by its check bits: `by` is the generator, `bits` how many. @param {number} n @param {number} by @param {number} bits */
function checked(n, by, bits) {
  let left = n << bits;
  for (let i = 31; i >= bits; i--) if ((left >>> i) & 1) left ^= by << (i - bits);
  return (n << bits) | left;
}

/** @type {((r: number, c: number) => boolean)[]} */
const MASKS = [(r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (_, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => ((r >> 1) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];

/** How hard a pattern would be to read (lower is better): long runs, solid squares, look-alike corners, and balance. @param {boolean[][]} dark */
function trouble(dark) {
  const n = dark.length;
  let score = 0, on = 0;
  for (const across of [true, false]) {
    for (let a = 0; a < n; a++) {
      let line = "";
      for (let b = 0; b < n; b++) line += (across ? dark[a][b] : dark[b][a]) ? "1" : "0";
      for (const run of line.match(/0{5,}|1{5,}/g) ?? []) score += run.length - 2;
      for (let i = 0; i + 11 <= n; i++) if (["10111010000", "00001011101"].includes(line.slice(i, i + 11))) score += 40;
    }
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (dark[r][c]) on++;
      if (r && c && dark[r][c] === dark[r - 1][c] && dark[r][c] === dark[r][c - 1] && dark[r][c] === dark[r - 1][c - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((on / (n * n)) * 20 - 10)) * 10;
}

/** The dark squares of `text`'s QR code, by row, or null if it's too long for one. @param {string} text @returns {boolean[][] | null} */
export function qrSquares(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const room = VERSIONS.map(([, blocks]) => /** @type {number[][]} */ (blocks).reduce((sum, [many, size]) => sum + many * size, 0));
  const version = room.findIndex((size, i) => size * 8 >= 4 + (i < 9 ? 8 : 16) + bytes.length * 8) + 1;
  if (!version) return null;

  // The bytes: what kind, how long, the text, then filling.
  const bits = [];
  /** @param {number} value @param {number} count */
  const put = (value, count) => { for (let i = count - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) put(byte, 8);
  const total = room[version - 1];
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let i = 0; data.length < total; i++) data.push(i % 2 ? 17 : 236);

  // Split into blocks, each with its correction, and dealt out a byte from each in turn.
  const [count, shape] = /** @type {[number, number[][]]} */ (VERSIONS[version - 1]);
  const blocks = shape.flatMap(([many, size]) => Array.from({ length: many }, () => data.splice(0, size)));
  const fixes = blocks.map((block) => correction(block, count));
  /** @param {number[][]} lists */
  const dealt = (lists) => Array.from({ length: Math.max(...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => (i < l.length ? [l[i]] : []))).flat();
  const stream = [...dealt(blocks), ...dealt(fixes)];

  // The fixed parts: corners, alignment squares, timing lines, and room for the format and version.
  const n = version * 4 + 17;
  /** @type {(boolean | null)[][]} */
  const fixed = Array.from({ length: n }, () => Array(n).fill(null));
  for (const [top, left] of [[0, 0], [0, n - 7], [n - 7, 0]]) {
    for (let r = -1; r < 8; r++) {
      for (let c = -1; c < 8; c++) {
        if (fixed[top + r]?.[left + c] === undefined) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        fixed[top + r][left + c] = ring !== 2 && ring < 4;
      }
    }
  }
  for (const r of ALIGNED[version - 1]) {
    for (const c of ALIGNED[version - 1]) {
      if (fixed[r][c] !== null) continue; // a corner's there
      for (let y = -2; y < 3; y++) for (let x = -2; x < 3; x++) fixed[r + y][c + x] = Math.max(Math.abs(y), Math.abs(x)) !== 1;
    }
  }
  for (let i = 8; i < n - 8; i++) {
    fixed[6][i] ??= i % 2 === 0;
    fixed[i][6] ??= i % 2 === 0;
  }
  /** @param {(boolean | null)[][]} grid @param {number} mask */
  const label = (grid, mask) => {
    const format = checked(mask, 0x537, 10) ^ 0x5412; // error correction M is 00
    for (let i = 0; i < 15; i++) {
      const on = Boolean((format >> i) & 1);
      grid[i < 6 ? i : i < 8 ? i + 1 : n - 15 + i][8] = on;
      grid[8][i < 8 ? n - 1 - i : i === 8 ? 7 : 14 - i] = on;
    }
    grid[n - 8][8] = true;
    if (version < 7) return;
    const about = checked(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const on = Boolean((about >> i) & 1), a = Math.floor(i / 3), b = n - 11 + (i % 3);
      grid[a][b] = grid[b][a] = on;
    }
  };
  label(fixed, 0);

  // The bytes, in two-wide columns from the right, up and down in turn; then whichever mask reads best.
  /** @type {[number, number, boolean][]} */
  const path = [];
  let at = 0;
  for (let right = n - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let i = 0; i < n; i++) {
      const r = up ? n - 1 - i : i;
      for (const c of [right, right - 1]) {
        if (fixed[r][c] !== null) continue;
        path.push([r, c, Boolean(((stream[at >> 3] ?? 0) >> (7 - (at & 7))) & 1)]);
        at++;
      }
    }
  }
  const drawn = MASKS.map((mask, i) => {
    const grid = fixed.map((row) => [...row]);
    label(grid, i);
    for (const [r, c, on] of path) grid[r][c] = on !== mask(r, c);
    return /** @type {boolean[][]} */ (grid);
  });
  return drawn.reduce((best, grid) => (trouble(grid) < trouble(best) ? grid : best));
}

/** `text` as a QR code to show (an svg, dark on white with its margin, whatever the page's colours), or null if it's too long. @param {string} text @param {string} label */
export function qrCode(text, label) {
  const squares = qrSquares(text);
  if (!squares) return null;
  const NS = "http://www.w3.org/2000/svg", n = squares.length + 8;
  const svg = document.createElementNS(NS, "svg");
  for (const [name, value] of Object.entries({ viewBox: `0 0 ${n} ${n}`, role: "img", "aria-label": label, "shape-rendering": "crispEdges" })) svg.setAttribute(name, value);
  const back = document.createElementNS(NS, "path"), front = document.createElementNS(NS, "path");
  back.setAttribute("fill", "#fff");
  back.setAttribute("d", `M0 0h${n}v${n}H0z`);
  front.setAttribute("fill", "#000");
  front.setAttribute("d", squares.flatMap((row, r) => row.flatMap((on, c) => (on ? [`M${c + 4} ${r + 4}h1v1h-1z`] : []))).join(""));
  svg.append(back, front);
  return svg;
}
