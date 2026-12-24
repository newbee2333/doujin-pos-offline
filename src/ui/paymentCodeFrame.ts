// 只找收款图上三个方形定位标记，算出显示范围。不读码、不改原图。
export type CodeFrame = { x: number; y: number; width: number; height: number };
type Mark = { x: number; y: number; size: number };

function findMarks(pixels: Uint8ClampedArray, width: number, height: number) {
  const marks: Mark[] = [];
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const p = i * 4;
    mask[i] = Number(pixels[p] * 3 + pixels[p + 1] * 6 + pixels[p + 2] < 1280);
  }

  // 按连通区域找独立黑框。标记由 7 × 7 个小格组成，外圈和中心 3 × 3 为黑色。
  const queue = new Int32Array(mask.length);
  let end = 0;
  function visit(i: number) {
    if (mask[i] !== 1) return;
    mask[i] = 2;
    queue[end++] = i;
  }
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue;
    end = 0;
    visit(start);
    let left = width, right = 0, top = height, bottom = 0;
    for (let i = 0; i < end; i++) {
      const pos = queue[i], x = pos % width, y = Math.floor(pos / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x) visit(pos - 1);
      if (x + 1 < width) visit(pos + 1);
      if (y) visit(pos - width);
      if (y + 1 < height) visit(pos + width);
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (w < 10 || Math.abs(w - h) > w * .12 || end < .33 * w * h || end > .65 * w * h) continue;
    let misses = 0;
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const row = top + Math.floor((y + .5) * h / 7);
        const col = left + Math.floor((x + .5) * w / 7);
        const dark = Math.max(Math.abs(x - 3), Math.abs(y - 3)) !== 2;
        if (dark !== Boolean(mask[row * width + col])) misses++;
      }
    }
    if (misses <= 2) marks.push({ x: left + w / 2, y: top + h / 2, size: (w + h) / 2 });
    if (marks.length > 3) break;
  }
  return marks;
}

export function paymentCodeFrame(img: HTMLImageElement): CodeFrame | null {
  try {
    const scale = Math.min(1, 960 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    const width = canvas.width = Math.round(img.naturalWidth * scale);
    const height = canvas.height = Math.round(img.naturalHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx || !width || !height) return null;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    canvas.width = canvas.height = 0;
    const marks = findMarks(pixels, width, height);

    // 仅放大单个、摆正的方码。多码、斜拍或定位不确定时显示整张图。
    if (marks.length !== 3) return null;
    const [a, b, c] = marks.sort((l, r) => l.y - r.y);
    const [tl, tr] = a.x < b.x ? [a, b] : [b, a];
    const unit = (tl.size + tr.size + c.size) / 21;
    const dx = tr.x - tl.x, dy = c.y - tl.y;
    if (marks.some(m => Math.abs(m.size - unit * 7) > unit)
      || Math.max(Math.abs(tl.y - tr.y), Math.abs(tl.x - c.x), Math.abs(dx - dy)) > unit
      || dx < 13 * unit || dx > 175 * unit) return null;

    // 四边至少留出四格空白，底部多留一些，容纳常见收款图上的收款人。
    const side = Math.max(dx, dy) + unit * 7;
    const margin = Math.max(4.5 * unit, side * .15);
    const x = (tl.x + tr.x - side) / 2 - margin;
    const y = (tl.y + c.y - side) / 2 - margin;
    const w = side + margin * 2, h = w + side * .16;
    if (x < 0 || y < 0 || x + w > width || y + h > height
      || Math.max(w, h) > .85 * Math.max(width, height)) return null;
    return { x: x / width, y: y / height, width: w / width, height: h / height };
  } catch {
    // 部分浏览器不允许读取画布像素，原图仍可正常展示。
    return null;
  }
}
