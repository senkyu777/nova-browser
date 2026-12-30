// Рисует из build/icon.svg значок программы. Запуск: npx electron scripts/icon.cjs
const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

/**
 * Значки Windows бывают 16, 24, 32, 48 и 256 точек, а при масштабе 125, 150 и 175% их
 * умножают на это число. Каждый размер рисуется отдельно: иначе Windows растягивает
 * соседний, и звезда становится зубчатой.
 */
const SIZES = [16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 60, 64, 72, 80, 96, 128, 256];

const draw = (svg, sizes) => `(async () => {
  const text = ${JSON.stringify(svg)};
  const paint = async (size) => {
    const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
    doc.documentElement.setAttribute('width', size);
    doc.documentElement.setAttribute('height', size);
    if (size < 64) {
      // В мелком значке свечение и точки превращаются в грязь: звезда крупнее и чище.
      for (const id of ['dots', 'glow', 'shine']) doc.getElementById(id).remove();
      doc.getElementById('star').setAttribute('transform', 'translate(256 256) scale(1.16) translate(-256 -256)');
    }
    const img = new Image();
    img.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(doc));
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, size, size);
    return { size, png: c.toDataURL('image/png').split(',')[1], rgba: size < 256 ? btoa(String.fromCharCode(...g.getImageData(0, 0, size, size).data)) : '' };
  };
  const out = [];
  for (const size of ${JSON.stringify(sizes)}) out.push(await paint(size));
  return out;
})()`;

/** Кадр ICO: снизу вверх, BGRA, следом маска прозрачности. */
function bitmap(size, rgba) {
  const mask = Math.ceil(size / 32) * 4 * size;
  const b = Buffer.alloc(40 + size * size * 4 + mask);
  b.writeUInt32LE(40, 0);
  b.writeInt32LE(size, 4);
  b.writeInt32LE(size * 2, 8);
  b.writeUInt16LE(1, 12);
  b.writeUInt16LE(32, 14);
  b.writeUInt32LE(size * size * 4 + mask, 20);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const to = 40 + ((size - 1 - y) * size + x) * 4;
      [b[to], b[to + 1], b[to + 2], b[to + 3]] = [rgba[from + 2], rgba[from + 1], rgba[from], rgba[from + 3]];
    }
  }
  return b;
}

app.whenReady().then(async () => {
  const dir = join(__dirname, '..', 'build');
  const svg = readFileSync(join(dir, 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('about:blank');
  const pictures = await win.webContents.executeJavaScript(draw(svg, [...SIZES, 512]));
  writeFileSync(join(dir, 'icon.png'), Buffer.from(pictures.pop().png, 'base64'));

  const frames = pictures.map((p) => (p.rgba ? bitmap(p.size, Buffer.from(p.rgba, 'base64')) : Buffer.from(p.png, 'base64')));
  const head = Buffer.alloc(6 + frames.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(frames.length, 4);
  let at = head.length;
  frames.forEach((frame, i) => {
    const entry = 6 + i * 16;
    head[entry] = head[entry + 1] = SIZES[i] & 255;
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(frame.length, entry + 8);
    head.writeUInt32LE(at, entry + 12);
    at += frame.length;
  });
  writeFileSync(join(dir, 'icon.ico'), Buffer.concat([head, ...frames]));
  app.quit();
});
