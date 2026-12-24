// Turns a clip's frames into one looping picture, and into a sheet of its key frames.
import sharp from 'sharp';

/** An animated WebP, or a GIF, as a buffer. */
export function encode(frames, gif = false) {
  const film = sharp(frames.map((f) => f.png), { join: { animated: true } }).removeAlpha(), timing = { delay: frames.map((f) => f.ms), loop: 0 };
  return (gif ? film.gif({ ...timing, effort: 7, interFrameMaxError: 4 }) : film.webp({ ...timing, quality: 84, effort: 4 })).toBuffer();
}

/** The frames with these numbers side by side, as a PNG. */
export async function sheet(frames, keys, columns = 5) {
  const small = await Promise.all(keys.map((k) => sharp(frames[k].png).resize({ width: 360 }).toBuffer({ resolveWithObject: true })));
  const { width, height } = small[0].info;
  return sharp({ create: { width: width * Math.min(columns, keys.length), height: height * Math.ceil(keys.length / columns), channels: 3, background: '#444' } })
    .composite(small.map(({ data }, i) => ({ input: data, left: (i % columns) * width, top: Math.floor(i / columns) * height })))
    .png()
    .toBuffer();
}
