// 从 assets/icon.svg 生成多尺寸 ICO（PNG 压缩条目，Win Vista+ 原生支持）
// 用法：node tools/build-icon.js [输出路径]
const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');

const root = path.join(__dirname, '..');
const svgPath = path.join(root, 'assets', 'icon.svg');
const outPath = process.argv[2] || path.join(root, 'assets', 'icon.ico');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

const svg = fs.readFileSync(svgPath, 'utf8');

const entries = SIZES.map((size) => {
  const r = new Resvg(svg, { fitTo: { mode: 'width', value: size }, background: 'rgba(0,0,0,0)' });
  return { size, png: r.render().asPng() };
});

// ICONDIR
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);          // reserved
header.writeUInt16LE(1, 2);          // type: icon
header.writeUInt16LE(entries.length, 4);

const dirEntries = [];
let offset = 6 + entries.length * 16;
for (const e of entries) {
  const buf = Buffer.alloc(16);
  buf.writeUInt8(e.size >= 256 ? 0 : e.size, 0);  // width (0 = 256)
  buf.writeUInt8(e.size >= 256 ? 0 : e.size, 1);  // height
  buf.writeUInt8(0, 2);                           // palette
  buf.writeUInt8(0, 3);                           // reserved
  buf.writeUInt16LE(1, 4);                        // planes
  buf.writeUInt16LE(32, 6);                       // bitcount
  buf.writeUInt32LE(e.png.length, 8);             // bytes
  buf.writeUInt32LE(offset, 12);                  // offset
  dirEntries.push(buf);
  offset += e.png.length;
}

fs.writeFileSync(outPath, Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]));
console.log(`已生成 ${path.basename(outPath)}（${SIZES.join('/')}，${(fs.statSync(outPath).size / 1024).toFixed(1)} KB）`);
