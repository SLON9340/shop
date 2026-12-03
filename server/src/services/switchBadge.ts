import { createCanvas, loadImage } from '@napi-rs/canvas';

// Small colour mask of the horizontal Joy-Con + "2" lockup on the red end of a spine.
// Compare white lettering and red background separately so a solid red strip cannot match.
const badge = [
  '..........................',
  '..########................',
  '.##########.....##....##..',
  '.#####.####....#####..##..',
  '.##########...#######.##..',
  '..............###..#####..',
  '.##########...###...#####.',
  '.#........##..###....####.',
  '.####.....##...###....###.',
  '.##.#.....##....#......##.',
  '..#########...............',
  '..........................',
];
const whiteCount = badge.join('').split('#').length - 1;
const redCount = badge.length * badge[0]!.length - whiteCount;

export async function readSwitchBadges(bytes: Uint8Array, width: number, height: number) {
  const img = await loadImage(Buffer.from(bytes));
  if (img.width !== width || img.height !== height) return;
  const scale = Math.min(1, 480 / width, 1024 / height);
  const canvas = createCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const colors = new Uint8Array(canvas.width * canvas.height);
  for (let i = 0; i < colors.length; i++) {
    const r = pixels[i * 4]!, g = pixels[i * 4 + 1]!, b = pixels[i * 4 + 2]!;
    if (r > 65 && r > g * 1.65 && r > b * 1.35) colors[i] = 1;
    else if (g > 85 && g > r * 0.55 && b > r * 0.5) colors[i] = 2;
  }
  return (center: number, textHeight: number) => {
    const cy = center * scale;
    const dy = Math.max(3, textHeight * scale * 0.65);
    for (let step = 0.7; step < canvas.width * 0.19 / 26; step *= 1.10) {
      const firstY = Math.max(0, Math.floor(cy - dy - 6 * step));
      const lastY = Math.min(canvas.height - 1 - Math.ceil(11 * step), cy + dy - 6 * step);
      for (let y = firstY; y <= lastY; y++) {
        for (let x = 0; x < canvas.width * 0.18; x += 2) {
          const color = (a: number, b: number) => colors[(y + Math.round(b * step)) * canvas.width + x + Math.round(a * step)];
          if (color(4, 2) !== 2 || color(15, 6) !== 2 || color(12, 4) !== 1) continue;
          let whites = 0, reds = 0;
          for (const [b, row] of badge.entries()) {
            for (let a = 0; a < row.length; a++) {
              if (row[a] === '#') whites += Number(color(a, b) === 2);
              else reds += Number(color(a, b) === 1);
            }
          }
          if (whites / whiteCount > 0.76 && reds / redCount > 0.79) return true;
        }
      }
    }
    return false;
  };
}
