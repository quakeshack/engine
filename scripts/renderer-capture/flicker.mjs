/**
 * The flicker metric of `motion.mjs` and the PNG writer it needs, free of the browser so they can be checked on
 * synthetic frames. See docs/browser-verification.md, section 8.
 */
import { Buffer } from 'node:buffer';
import zlib from 'node:zlib';

/**
 * Brightness of every pixel of an RGBA picture (Rec. 709 weights on the stored values, so 0 to 255).
 * @param {Uint8ClampedArray | Uint8Array} rgba The picture.
 * @returns {Float32Array} One value per pixel.
 */
export function luminance(rgba) {
  const values = new Float32Array(rgba.length / 4);

  for (let index = 0; index < values.length; index++) {
    values[index] = 0.2126 * rgba[index * 4] + 0.7152 * rgba[index * 4 + 1] + 0.0722 * rgba[index * 4 + 2];
  }

  return values;
}

/**
 * The absolute second difference over time of one frame, |f(t+1) - 2 f(t) + f(t-1)|, per pixel. Steady motion
 * (a gradient sliding across the picture) adds little, a value that jumps for a frame adds a lot.
 * @param {Float32Array} previous Brightness of frame t - 1.
 * @param {Float32Array} current Brightness of frame t.
 * @param {Float32Array} next Brightness of frame t + 1.
 * @returns {Float32Array} One value per pixel.
 */
export function secondDifference(previous, current, next) {
  const values = new Float32Array(current.length);

  for (let index = 0; index < values.length; index++) {
    values[index] = Math.abs(next[index] - 2 * current[index] + previous[index]);
  }

  return values;
}

/**
 * Mean of a per-pixel picture over each cell of a grid.
 * @param {Float32Array} values One value per pixel.
 * @param {number} width Picture width.
 * @param {number} height Picture height.
 * @param {number} columns Cells across.
 * @param {number} rows Cells down.
 * @returns {number[]} The cell means, row by row.
 */
export function cellMeans(values, width, height, columns, rows) {
  const sums = new Float64Array(columns * rows);
  const counts = new Uint32Array(columns * rows);

  for (let y = 0; y < height; y++) {
    const row = Math.min(rows - 1, Math.floor((y * rows) / height));

    for (let x = 0; x < width; x++) {
      const cell = row * columns + Math.min(columns - 1, Math.floor((x * columns) / width));

      sums[cell] += values[y * width + x];
      counts[cell]++;
    }
  }

  return Array.from(sums, (sum, cell) => (counts[cell] === 0 ? 0 : sum / counts[cell]));
}

/**
 * The flicker of a sequence of frames: per cell of the grid, the mean over time of the cell's mean absolute second
 * difference, and the score of every frame so the worst can be shown.
 * @param {Array<Uint8ClampedArray | Uint8Array>} frames RGBA pictures of one size, in time order, at least three.
 * @param {number} width Picture width.
 * @param {number} height Picture height.
 * @param {number} columns Cells across.
 * @param {number} rows Cells down.
 * @returns {{ cells: number[], mean: number, peak: number[], frameScores: number[] }} `cells` is the metric per cell
 * (row by row), `mean` its mean over the picture, `peak` the largest single-frame value per cell (a pop is a spike
 * the mean smooths), `frameScores[i]` the picture mean of the second difference at `frames[i + 1]`.
 */
export function flicker(frames, width, height, columns, rows) {
  if (frames.length < 3) {
    throw new Error('the second difference needs at least three frames');
  }

  const brightness = frames.map(luminance);
  const sums = new Float64Array(columns * rows);
  const peak = new Array(columns * rows).fill(0);
  const frameScores = [];

  for (let time = 1; time < frames.length - 1; time++) {
    const means = cellMeans(secondDifference(brightness[time - 1], brightness[time], brightness[time + 1]), width, height, columns, rows);

    frameScores.push(means.reduce((total, value) => total + value, 0) / means.length);

    for (let cell = 0; cell < means.length; cell++) {
      sums[cell] += means[cell];
      peak[cell] = Math.max(peak[cell], means[cell]);
    }
  }

  const cells = Array.from(sums, (sum) => sum / (frames.length - 2));

  return { cells, mean: cells.reduce((total, value) => total + value, 0) / cells.length, peak, frameScores };
}

/**
 * The picture of the second difference at one frame, for looking at where a pop happened.
 * @param {Array<Uint8ClampedArray | Uint8Array>} frames The frames of `flicker`.
 * @param {number} time Index of the middle frame, 1 to frames.length - 2.
 * @param {number} gain How much to brighten the difference (it is small).
 * @returns {Uint8Array} A grey RGBA picture.
 */
export function differencePicture(frames, time, gain = 8) {
  const [previous, current, next] = [time - 1, time, time + 1].map((index) => luminance(frames[index]));
  const difference = secondDifference(previous, current, next);
  const rgba = new Uint8Array(difference.length * 4);

  for (let index = 0; index < difference.length; index++) {
    const value = Math.min(255, difference[index] * gain);

    rgba.set([value, value, value, 255], index * 4);
  }

  return rgba;
}

/**
 * Mean absolute difference of two pictures' brightness, a check that two settings actually differ.
 * @param {Uint8ClampedArray | Uint8Array} first RGBA picture.
 * @param {Uint8ClampedArray | Uint8Array} second RGBA picture of the same size.
 * @returns {number} The mean, 0 to 255.
 */
export function meanDifference(first, second) {
  const [a, b] = [luminance(first), luminance(second)];
  let total = 0;

  for (let index = 0; index < a.length; index++) {
    total += Math.abs(a[index] - b[index]);
  }

  return total / a.length;
}

/**
 * Magnifies the brightness gradient of a picture to a larger one by repeating pixels, so a quarter-size frame can
 * be looked at.
 * @param {Uint8ClampedArray | Uint8Array} rgba The picture.
 * @param {number} width Its width.
 * @param {number} height Its height.
 * @param {number} factor Whole-number scale.
 * @returns {{ rgba: Uint8Array, width: number, height: number }} The larger picture.
 */
export function enlarge(rgba, width, height, factor) {
  const scaled = new Uint8Array(width * factor * height * factor * 4);

  for (let y = 0; y < height * factor; y++) {
    for (let x = 0; x < width * factor; x++) {
      const source = (Math.floor(y / factor) * width + Math.floor(x / factor)) * 4;

      scaled.set(rgba.subarray(source, source + 4), (y * width * factor + x) * 4);
    }
  }

  return { rgba: scaled, width: width * factor, height: height * factor };
}

/**
 * Encodes an RGBA picture as PNG (8 bit, no filtering).
 * @param {Uint8ClampedArray | Uint8Array} rgba The picture.
 * @param {number} width Its width.
 * @param {number} height Its height.
 * @returns {Buffer} The file's bytes.
 */
export function encodePng(rgba, width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    const crc = Buffer.alloc(4);

    length.writeUInt32BE(data.length);
    crc.writeUInt32BE(zlib.crc32(body));

    return Buffer.concat([length, body, crc]);
  };

  const header = Buffer.alloc(13);

  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);

  // every scanline starts with its filter type, 0 for none
  const raw = Buffer.alloc((width * 4 + 1) * height);

  for (let y = 0; y < height; y++) {
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
