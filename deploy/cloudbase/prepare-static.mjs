import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { assertBundleCarriesGateway } from './verifyStaticBundle.mjs';

// 当前文件：CloudBase 静态托管上传前的收尾：补 /obs 入口、写 runtime-config.js，并核对网关地址已经编进 bundle。
//
// 网关地址必须已经在 bundle 里，不能只靠这里生成的 runtime-config.js：它是上传前才补的，漏生成、
// 上传顺序不对或缓存没更新时，回退地址会落到空串，/api、/kugou、/netease 全指向静态域名。
// runtime-config.js 仍然保留，方便 Docker 部署和临时改地址。

const cloudbaseDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(cloudbaseDir, '..', '..');
const distDir = path.join(repoRoot, 'dist');
const obsDir = path.join(distDir, 'obs');
const apiBase = (process.env.FOLIA_API_BASE || '').trim().replace(/\/+$/, '');

await assertBundleCarriesGateway(distDir, apiBase);

await mkdir(obsDir, { recursive: true });
await copyFile(path.join(distDir, 'index.html'), path.join(obsDir, 'index.html'));

// apiBase 为空时不写这一项：空串会被当成「已配置成同源」，反而盖掉 bundle 里的网关地址。
await writeFile(
    path.join(distDir, 'runtime-config.js'),
    `// 当前文件：CloudBase 静态托管的运行时配置，由 prepare-static.mjs 生成。\n`
    + `window.__FOLIA_RUNTIME_CONFIG__ = { ...(window.__FOLIA_RUNTIME_CONFIG__ || {})`
    + `${apiBase ? `, apiBase: ${JSON.stringify(apiBase)}` : ''} };\n`,
);

console.log(path.join(obsDir, 'index.html'));
console.log(`apiBase=${apiBase || '(same origin)'}`);
