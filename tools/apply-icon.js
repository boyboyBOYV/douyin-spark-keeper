// 把 assets/icon.ico 写进打包好的 exe（pkg 本身不支持 --icon）
// 用法：node tools/apply-icon.js dist/douyin-spark-keeper.exe assets/icon.ico
const fs = require('fs');
const path = require('path');
const { NtExecutable, NtExecutableResource, Resource, Data } = require('resedit');

const exePath = process.argv[2];
const icoPath = process.argv[3];

if (!exePath || !icoPath) {
  console.error('用法: node tools/apply-icon.js <exe> <ico>');
  process.exit(1);
}
if (!fs.existsSync(exePath)) {
  console.error('找不到 exe:', exePath);
  process.exit(1);
}
if (!fs.existsSync(icoPath)) {
  console.error('找不到 ico:', icoPath);
  process.exit(1);
}

const exe = NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = NtExecutableResource.from(exe);
const iconFile = Data.IconFile.from(fs.readFileSync(icoPath));
const icons = iconFile.icons.map((i) => i.data);

const groups = res.entries.filter((e) => e.type === 14); // RT_GROUP_ICON
if (groups.length === 0) {
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, 1033, icons);
} else {
  for (const g of groups) {
    Resource.IconGroupEntry.replaceIconsForResource(res.entries, g.id, g.lang, icons);
  }
}

res.outputResource(exe, true);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log(`图标已写入 ${path.basename(exePath)}（替换 ${Math.max(groups.length, 1)} 个图标组）`);
