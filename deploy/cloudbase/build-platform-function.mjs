import { chmod, cp, mkdir, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// 当前文件：组装一个音乐平台 API 的 HTTP 云函数部署包（folia-kugou / folia-netease），生产依赖随包带上，
// CloudBase 不在云端安装。用法：node deploy/cloudbase/build-platform-function.mjs kugou|netease

const cloudbaseDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(cloudbaseDir, '..', '..');
const platform = process.argv[2];
if (platform !== 'kugou' && platform !== 'netease') {
    throw new Error('Usage: node deploy/cloudbase/build-platform-function.mjs <kugou|netease>');
}

const sourceDir = path.join(cloudbaseDir, `${platform}-api`);
const outputDir = path.join(cloudbaseDir, '.build', `folia-${platform}`);

await rm(outputDir, { recursive: true, force: true });
await mkdir(outputDir, { recursive: true });

await cp(path.join(sourceDir, 'package.json'), path.join(outputDir, 'package.json'));
// 依赖清单与锁文件和 Docker 镜像同源，两边不会各装一个版本。
await cp(path.join(repoRoot, 'deploy', 'docker', `${platform}-api`, 'package-lock.json'), path.join(outputDir, 'package-lock.json'));

const npmCommand = process.platform === 'win32' ? 'npm.cmd ci --omit=dev --no-audit --no-fund' : 'npm ci --omit=dev --no-audit --no-fund';
execFileSync(npmCommand, {
    cwd: outputDir,
    stdio: 'inherit',
    shell: true,
});

// Same hardening as the Docker image: do not forward the proxy or container IP to the platform.
execFileSync(process.execPath, [
    path.join(repoRoot, 'deploy', 'docker', 'scripts', 'patch-music-api-client-ip.mjs'),
    platform,
], { cwd: outputDir, stdio: 'inherit' });

await cp(path.join(sourceDir, 'scf_bootstrap'), path.join(outputDir, 'scf_bootstrap'));
await chmod(path.join(outputDir, 'scf_bootstrap'), 0o755);

console.log(outputDir);
