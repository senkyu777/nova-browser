// Рисует build/icon.png. Запуск: npx electron scripts/icon.cjs
const { app, BrowserWindow } = require('electron');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const draw = `(() => {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.beginPath();
  g.roundRect(16, 16, 480, 480, 116);
  g.clip();
  const bg = g.createRadialGradient(256, 236, 20, 256, 256, 360);
  bg.addColorStop(0, '#1c3474');
  bg.addColorStop(0.55, '#0b1431');
  bg.addColorStop(1, '#04060f');
  g.fillStyle = bg;
  g.fillRect(0, 0, 512, 512);
  g.fillStyle = 'rgba(213,224,255,.75)';
  for (const [x, y, r] of [[112, 130, 6], [404, 112, 5], [388, 396, 7], [126, 392, 5]]) {
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  const star = (R, r) => {
    g.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2 - Math.PI / 2, b = a + Math.PI / 2, m = a + Math.PI / 4;
      if (!i) g.moveTo(256 + R * Math.cos(a), 256 + R * Math.sin(a));
      g.quadraticCurveTo(256 + r * Math.cos(m), 256 + r * Math.sin(m), 256 + R * Math.cos(b), 256 + R * Math.sin(b));
    }
    g.closePath();
  };
  star(186, 34);
  g.shadowColor = '#6c9dff';
  g.shadowBlur = 70;
  g.fillStyle = '#6c9dff';
  g.fill();
  g.shadowBlur = 26;
  star(172, 26);
  g.fillStyle = '#f1f5ff';
  g.fill();
  return c.toDataURL('image/png');
})()`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('about:blank');
  const url = await win.webContents.executeJavaScript(draw);
  const dir = join(__dirname, '..', 'build');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'icon.png'), Buffer.from(url.split(',')[1], 'base64'));
  app.quit();
});
