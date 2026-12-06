import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertBundleCarriesGateway, inspectStaticBundle } from '../../../deploy/cloudbase/verifyStaticBundle.mjs';

// 当前文件：验证 CloudBase 部署产物的接口地址核对。每一道断言都对应一次线上事故：回退地址为空且
// runtime-config.js 缺失时全 404；网易云地址为空时发请求前就失败；bundle 结构变了核对不能静默放行。

const GATEWAY = 'https://env-1306615482.ap-shanghai.app.tcloudbase.com';

// 与 Vite 产物同形：runtimeConfig 导出 n(resolveWebApiBase)、r(resolveWebApiUrl)、t(getWebAiProvider)，
// bootstrap 以 `import{n as X,...}from"./runtimeConfig-<hash>.js"` 引入后按别名调用。
const runtimeConfigChunk = (fallback: string) => [
    'var e=e=>e===`openai`?`openai`:`gemini`,t=e=>e.replace(/\\/+$/,``),',
    'n=()=>{if(typeof window<`u`){let e=window.__FOLIA_RUNTIME_CONFIG__?.apiBase;if(typeof e==`string`)return t(e.trim())}',
    `return t(\`${fallback}\`)},`,
    'r=e=>{let t=n();return t?\`${t}${e.startsWith(\`/\`)?e:\`/\${e}\`}\`:e},',
    'i=e=>{let t=e.trim().replace(/\\/+$/,``);return t?t.startsWith(\`/\`)?\`${n()}${t}\`:t:\`\`},',
    'export{i as n,r,a as t};',
].join('');

const bootstrapChunk = (netease: string, kugou: string, qq: string, alias = 'Vd') => [
    `import{n as ${alias},r as Jre,t as Yre}from"./runtimeConfig-abc123.js";`,
    `const netease=()=>${alias}(${netease});`,
    `const kugou=()=>${alias}(${kugou});`,
    `const qq=()=>${alias}(${qq});`,
].join('');

const NETEASE_UNSET = 'typeof process<`u`&&{}.VITE_NETEASE_API_BASE||``';

let distDir = '';

const writeBundle = async (files: Record<string, string>) => {
    const assetsDir = path.join(distDir, 'assets');
    await rm(assetsDir, { recursive: true, force: true });
    await mkdir(assetsDir, { recursive: true });
    await Promise.all(Object.entries(files).map(([name, content]) => writeFile(path.join(assetsDir, name), content)));
};

const errors = async (apiBase = GATEWAY) => (await inspectStaticBundle(distDir, apiBase)).filter(finding => finding.level === 'error');

beforeEach(async () => {
    distDir = await mkdtemp(path.join(tmpdir(), 'folia-static-bundle-'));
});

afterEach(async () => {
    await rm(distDir, { recursive: true, force: true });
});

describe('CloudBase 静态产物的接口地址核对', () => {
    it('三个平台的地址和网关回退都编对了，没有问题', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(GATEWAY),
            'bootstrap-xyz.js': bootstrapChunk('`/netease`', '`/kugou`', '`/api/qq`'),
        });

        expect(await errors()).toEqual([]);
        await expect(assertBundleCarriesGateway(distDir, GATEWAY)).resolves.toBeUndefined();
    });

    it('回退地址是空串时报错：runtime-config.js 缺失时全 404', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(''),
            'bootstrap-xyz.js': bootstrapChunk('`/netease`', '`/kugou`', '`/api/qq`'),
        });

        const found = await errors();
        expect(found).toHaveLength(1);
        expect(found[0].message).toContain('VITE_API_BASE');
        expect(found[0].message).toContain(GATEWAY);
    });

    it('网易云地址没设时报错，酷狗和 QQ 不受牵连', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(GATEWAY),
            'bootstrap-xyz.js': bootstrapChunk(NETEASE_UNSET, '`/kugou`', '`/api/qq`'),
        });

        const found = await errors();
        expect(found).toHaveLength(1);
        expect(found[0].message).toContain('VITE_NETEASE_API_BASE');
        expect(found[0].message).toContain('「」');
    });

    it('平台的地址设成了别的值时报错', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(GATEWAY),
            'bootstrap-xyz.js': bootstrapChunk('`/netease`', '`https://kugou.example.com`', '`/api/qq`'),
        });

        const found = await errors();
        expect(found).toHaveLength(1);
        expect(found[0].message).toContain('kugou');
        expect(found[0].message).toContain('https://kugou.example.com');
    });

    it('压缩后的别名变了也认得出调用点', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(GATEWAY),
            'bootstrap-xyz.js': bootstrapChunk('`/netease`', '`/kugou`', '`/api/qq`', 'Zq9'),
        });

        expect(await errors()).toEqual([]);
    });

    it('网关地址带结尾斜杠时不算不一致', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(`${GATEWAY}/`),
            'bootstrap-xyz.js': bootstrapChunk('`/netease`', '`/kugou`', '`/api/qq`'),
        });

        expect(await errors(`${GATEWAY}/`)).toEqual([]);
    });

    it('没有产物引用 runtimeConfig 时报错，不静默放行', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(GATEWAY),
            'bootstrap-xyz.js': 'console.log("nothing here")',
        });

        const found = await errors();
        expect(found).toHaveLength(1);
        expect(found[0].message).toContain('找不到引用');
    });

    it('找不到 runtimeConfig 的 chunk 时报错', async () => {
        await writeBundle({ 'bootstrap-xyz.js': bootstrapChunk('`/netease`', '`/kugou`', '`/api/qq`') });

        const found = await errors();
        expect(found).toHaveLength(1);
        expect(found[0].message).toContain('runtimeConfig-*.js');
    });

    it('没给网关地址时只核对平台地址，不核对回退分支', async () => {
        await writeBundle({
            'runtimeConfig-abc123.js': runtimeConfigChunk(''),
            'bootstrap-xyz.js': bootstrapChunk('`/netease`', '`/kugou`', '`/api/qq`'),
        });

        expect(await errors('')).toEqual([]);
    });
});
