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
 * The flicker metric taken one frame at a time, so a long path at full size need not be held in memory. Push the
 * frames in time order; every push after the second completes the triple whose middle is the frame before it.
 */
export class FlickerAccumulator {
  /**
   * @param {number} width Picture width.
   * @param {number} height Picture height.
   * @param {number} columns Cells across.
   * @param {number} rows Cells down.
   * @param {number} worstCount How many of the highest-scoring frames to keep with their pictures (0 for none).
   */
  constructor(width, height, columns, rows, worstCount = 0) {
    this.width = width;
    this.height = height;
    this.columns = columns;
    this.rows = rows;
    this.worstCount = worstCount;
    this.sums = new Float64Array(columns * rows);
    this.peak = new Array(columns * rows).fill(0);
    this.frameScores = [];
    this.worst = [];
    this.window = [];
  }

  /**
   * Adds the next frame.
   * @param {Float32Array} brightness The frame's brightness (`luminance`).
   * @param {Uint8ClampedArray | Uint8Array | null} rgba The frame's picture, kept only if it becomes one of the worst.
   */
  push(brightness, rgba = null) {
    this.window.push({ brightness, rgba });

    if (this.window.length > 3) {
      this.window.shift();
    }

    if (this.window.length === 3) {
      this.#addTriple();
    }
  }

  #addTriple() {
    const [previous, current, next] = this.window;
    const difference = secondDifference(previous.brightness, current.brightness, next.brightness);
    const means = cellMeans(difference, this.width, this.height, this.columns, this.rows);
    const score = means.reduce((total, value) => total + value, 0) / means.length;
    const frame = this.frameScores.length + 1;

    this.frameScores.push(score);

    for (let cell = 0; cell < means.length; cell++) {
      this.sums[cell] += means[cell];
      this.peak[cell] = Math.max(this.peak[cell], means[cell]);
    }

    if (this.worstCount > 0 && current.rgba !== null) {
      this.#keepIfWorst(score, frame, current.rgba, difference);
    }
  }

  #keepIfWorst(score, frame, rgba, difference) {
    if (this.worst.length === this.worstCount && score <= this.worst.at(-1).score) {
      return;
    }

    this.worst.push({ score, frame, rgba: new Uint8Array(rgba), difference: greyPicture(difference, 8) });
    this.worst.sort((a, b) => b.score - a.score);
    this.worst.length = Math.min(this.worst.length, this.worstCount);
  }

  /**
   * The metric of the frames pushed so far.
   * @returns {{ cells: number[], mean: number, lowerHalf: number, peak: number[], frameScores: number[], worst: Array<{ score: number, frame: number, rgba: Uint8Array, difference: Uint8Array }> }}
   * `cells` per cell row by row, `mean` over the picture, `lowerHalf` over the lower half of the rows, `peak` the
   * largest single-frame value per cell, `frameScores[i]` the picture mean at frame i + 1, `worst` the highest-scoring
   * frames.
   */
  result() {
    if (this.frameScores.length === 0) {
      throw new Error('the second difference needs at least three frames');
    }

    const cells = Array.from(this.sums, (sum) => sum / this.frameScores.length);
    const lowerCells = cells.slice(Math.ceil(this.rows / 2) * this.columns);

    return {
      cells,
      mean: cells.reduce((total, value) => total + value, 0) / cells.length,
      lowerHalf: lowerCells.reduce((total, value) => total + value, 0) / lowerCells.length,
      peak: this.peak,
      frameScores: this.frameScores,
      worst: this.worst,
    };
  }
}

/**
 * The flicker of a sequence of frames: per cell of the grid, the mean over time of the cell's mean absolute second
 * difference, and the score of every frame so the worst can be shown.
 * @param {Array<Uint8ClampedArray | Uint8Array>} frames RGBA pictures of one size, in time order, at least three.
 * @param {number} width Picture width.
 * @param {number} height Picture height.
 * @param {number} columns Cells across.
 * @param {number} rows Cells down.
 * @returns {ReturnType<FlickerAccumulator['result']>} See `FlickerAccumulator.result`.
 */
export function flicker(frames, width, height, columns, rows) {
  const accumulator = new FlickerAccumulator(width, height, columns, rows);

  for (const frame of frames) {
    accumulator.push(luminance(frame));
  }

  return accumulator.result();
}

/**
 * Brightness stored in 16 bits (in 1/64 of a level), so the frames of a long path at full size can be kept for the
 * masks that are only known once every run of a mode is done.
 * @param {Float32Array} brightness Brightness, 0 to 255.
 * @returns {Uint16Array} The same in 1/64 levels.
 */
export function packBrightness(brightness) {
  const packed = new Uint16Array(brightness.length);

  for (let index = 0; index < brightness.length; index++) {
    packed[index] = Math.round(brightness[index] * BRIGHTNESS_STEPS);
  }

  return packed;
}

/** The steps per level of `packBrightness`. */
const BRIGHTNESS_STEPS = 64;

/**
 * The pixels where two pictures of the same view differ in brightness by more than a threshold: with a layer on and off,
 * the pixels the layer changes.
 * @param {Uint16Array} first Packed brightness (`packBrightness`) of one picture.
 * @param {Uint16Array} second Packed brightness of the other, of the same size.
 * @param {number} threshold Levels (0 to 255) a pixel has to change by.
 * @returns {Uint8Array} 1 where they differ by more, 0 elsewhere.
 */
export function differenceMask(first, second, threshold) {
  const mask = new Uint8Array(first.length);
  const steps = threshold * BRIGHTNESS_STEPS;

  for (let index = 0; index < first.length; index++) {
    mask[index] = Math.abs(first[index] - second[index]) > steps ? 1 : 0;
  }

  return mask;
}

/**
 * The flicker metric over the masked pixels only: the mean of |f(t+1) - 2 f(t) + f(t-1)| over every pixel the mask of
 * frame t covers, over the whole path.
 * @param {Uint16Array[]} frames Packed brightness (`packBrightness`) of the frames, in time order, at least three.
 * @param {(time: number) => Uint8Array} maskAt The mask of a frame, 1 where a pixel counts (made when asked, so a long
 * path need not hold every mask).
 * @returns {{ mean: number, coverage: number, frameScores: number[] }} The mean in levels, the share of pixels the
 * masks of the middle frames covered, and the masked mean per frame (`frameScores[i]` is frame i + 1, 0 where the mask is
 * empty).
 */
export function maskedFlicker(frames, maskAt) {
  if (frames.length < 3) {
    throw new Error('the second difference needs at least three frames');
  }

  let sum = 0;
  let count = 0;
  let pixels = 0;
  const frameScores = [];

  for (let time = 1; time < frames.length - 1; time++) {
    const [previous, current, next, mask] = [frames[time - 1], frames[time], frames[time + 1], maskAt(time)];
    let frameSum = 0;
    let frameCount = 0;

    for (let index = 0; index < current.length; index++) {
      if (mask[index] !== 0) {
        frameSum += Math.abs(next[index] - 2 * current[index] + previous[index]);
        frameCount++;
      }
    }

    sum += frameSum;
    count += frameCount;
    pixels += current.length;
    frameScores.push(frameCount === 0 ? 0 : frameSum / frameCount / BRIGHTNESS_STEPS);
  }

  return { mean: count === 0 ? 0 : sum / count / BRIGHTNESS_STEPS, coverage: count / pixels, frameScores };
}

/**
 * A grey RGBA picture of per-pixel values.
 * @param {Float32Array} values One value per pixel.
 * @param {number} gain What a value is multiplied by (clamped at 255).
 * @returns {Uint8Array} The picture.
 */
function greyPicture(values, gain) {
  const rgba = new Uint8Array(values.length * 4);

  for (let index = 0; index < values.length; index++) {
    const value = Math.min(255, values[index] * gain);

    rgba[index * 4] = value;
    rgba[index * 4 + 1] = value;
    rgba[index * 4 + 2] = value;
    rgba[index * 4 + 3] = 255;
  }

  return rgba;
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

  return greyPicture(secondDifference(previous, current, next), gain);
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
