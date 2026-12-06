import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

// 当前文件：核对 CloudBase 部署产物里的接口地址，缺了就让构建停在本地，而不是上线后登录页才失败。
//
// 核对两件事，每一件都对应过一次线上事故：
// 1. runtimeConfig 的回退分支（VITE_API_BASE）是网关地址。这个地址还依赖上传前生成的 runtime-config.js；
//    一旦它缺失或没更新，回退分支是空串时 /api、/kugou、/netease 会被按同源解析到静态域名，全部 404。
// 2. 三个平台的相对前缀（/netease、/kugou、/api/qq）都交给了 runtimeConfig 的地址解析函数。网易云那次是
//    构建时漏设 VITE_NETEASE_API_BASE，地址成了空串，发请求前就失败。
//
// 压缩后的变量名每次构建都会变，所以不按名字找：先从 import 语句取 runtimeConfig 导出的全部别名，再看
// 哪个别名被用三个平台前缀调用（resolveWebApiUrl 只会收到 /api/... 这类路径，不会误认）。

const readText = (filePath) => readFile(filePath, 'utf8');

const trimTrailingSlash = (value) => value.replace(/\/+$/, '');

const EXPECTED = { netease: '/netease', kugou: '/kugou', qq: '/api/qq' };
const ORDER = ['netease', 'kugou', 'qq'];

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 读 runtimeConfig 的 chunk，交回：Vite 内联 VITE_API_BASE 的那个回退字面量。 */
const readRuntimeConfig = async (assetsDir, runtimeConfigName) => {
    const text = await readText(path.join(assetsDir, runtimeConfigName));
    // 回退分支紧跟在读 apiBase 的那句之后：`...__FOLIA_RUNTIME_CONFIG__?.apiBase...return t(\`...\`)`。
    // 只在这个窗口里找，避免把 chunk 里别的 return 当成回退地址。
    const anchor = text.indexOf('__FOLIA_RUNTIME_CONFIG__?.apiBase');
    const window = anchor >= 0 ? text.slice(anchor, anchor + 800) : text;
    const fallbackMatch = /return\s+[\w$]+\(`([^`]*)`\)/.exec(window);
    return { fallback: fallbackMatch ? fallbackMatch[1] : '' };
};

/** 从 bootstrap 的 import 语句里取出 runtimeConfig 导出的全部本地别名（可能不止一条 import）。 */
const findImportedAliases = (bootstrapText, runtimeConfigName) => {
    const importPattern = new RegExp(
        `import\\{([^}]*)\\}from"\\./${escapeRegExp(runtimeConfigName)}"`,
        'g',
    );
    const aliases = [];
    for (const importMatch of bootstrapText.matchAll(importPattern)) {
        for (const clause of importMatch[1].split(',')) {
            const named = /^\s*[\w$]+\s+as\s+([\w$]+)\s*$/.exec(clause);
            if (named) aliases.push(named[1]);
            else if (/^\s*[\w$]+\s*$/.test(clause)) aliases.push(clause.trim());
        }
    }
    return aliases.length ? aliases : null;
};

/**
 * 扫出 `alias(...)` 的实参。压缩产物里实参是单个模板字面量或一个带括号的表达式，
 * 这里按括号配对取完整实参，不限制长度。
 */
const readCallArguments = (text, alias) => {
    const results = [];
    const head = new RegExp(`(?<![\\w$])${escapeRegExp(alias)}\\(`, 'g');
    for (const match of text.matchAll(head)) {
        let depth = 1;
        let index = match.index + match[0].length;
        const start = index;
        while (index < text.length && depth > 0) {
            const char = text[index];
            if (char === '(') depth += 1;
            else if (char === ')') depth -= 1;
            index += 1;
        }
        if (depth === 0) results.push(text.slice(start, index - 1));
    }
    return results;
};

/** 把一个实参解析成：哪一家、什么值；认不出的字面量交给调用方按顺序补位。 */
const classifyArgument = (argument) => {
    // 设了构建变量时 Vite 直接内联成字面量：`/kugou`。没设时是 `typeof process<`u`&&{}.VITE_X_API_BASE||``。
    const unset = /VITE_(NETEASE|KUGOU|QQ)_API_BASE\|\|``/.exec(argument);
    if (unset) return { id: unset[1].toLowerCase(), value: '', unset: true };
    const literal = /^`([^`]*)`$/.exec(argument.trim());
    if (!literal) return null;
    const id = ORDER.find(key => EXPECTED[key] === literal[1]);
    // 设成了别的值（例如一个绝对地址）认不出来：记下值，按出现顺序补位。
    return id ? { id, value: literal[1] } : { id: null, value: literal[1] };
};

/**
 * 读 dist/assets 里的产物，交回每一条核对结果。
 *
 * `apiBase` 是 prepare-static.mjs 收到的网关地址（不带结尾斜杠，空串表示没设）。空串时只核对平台前缀。
 */
export const inspectStaticBundle = async (distDir, apiBase) => {
    const assetsDir = path.join(distDir, 'assets');
    const fileNames = (await readdir(assetsDir)).filter(name => name.endsWith('.js'));
    const runtimeConfigName = fileNames.find(name => /^runtimeConfig-[^/\\]+\.js$/.test(name));
    const findings = [];

    if (!runtimeConfigName) {
        findings.push({ level: 'error', message: 'dist/assets 里找不到 runtimeConfig-*.js' });
        return findings;
    }

    const { fallback } = await readRuntimeConfig(assetsDir, runtimeConfigName);
    // 两边都去掉结尾斜杠再比：VITE_API_BASE 写成 `https://<gateway>/` 是合法的，运行时也会去掉它。
    if (apiBase && trimTrailingSlash(fallback) !== trimTrailingSlash(apiBase)) {
        findings.push({
            level: 'error',
            message: `${runtimeConfigName} 的回退地址是「${fallback}」，不是网关地址「${apiBase}」：`
                + '构建时没把 VITE_API_BASE 设成网关地址。runtime-config.js 是上传前才生成的，'
                + '缺失或没更新时地址必须在构建期已经编进 bundle。',
        });
    }

    // 找出引用 runtimeConfig 的 chunk，并在其中认出发送平台请求的那个别名。
    const seen = new Map();
    const unnamed = [];
    let bestAlias = null;
    let bestHitCount = 0;
    for (const fileName of fileNames) {
        if (fileName === runtimeConfigName) continue;
        const text = await readText(path.join(assetsDir, fileName));
        const aliases = findImportedAliases(text, runtimeConfigName);
        if (!aliases) continue;

        for (const alias of aliases) {
            const hits = [];
            for (const argument of readCallArguments(text, alias)) {
                const classified = classifyArgument(argument);
                if (classified) hits.push(classified);
            }
            if (!hits.length) continue;
            for (const hit of hits) {
                if (hit.id) seen.set(hit.id, { fileName, value: hit.value, unset: hit.unset });
                else unnamed.push({ fileName, value: hit.value });
            }
            // 地址解析函数会被多家平台调用，命中最多、覆盖到不同平台的那个才是它。
            if (hits.length > bestHitCount) {
                bestHitCount = hits.length;
                bestAlias = alias;
            }
        }
    }

    if (!bestAlias) {
        findings.push({
            level: 'error',
            message: `找不到引用 ${runtimeConfigName} 的调用点，无法核对平台地址：bundle 结构可能变了，这道核对要更新。`,
        });
        return findings;
    }

    // 认不出来的值按出现顺序补位，顺序和 web/index.ts 的注册顺序一致（netease、kugou、qq）。
    for (const id of ORDER) {
        if (seen.has(id)) continue;
        const next = unnamed.shift();
        if (next) seen.set(id, next);
    }

    for (const id of ORDER) {
        const found = seen.get(id);
        if (!found) {
            findings.push({ level: 'error', message: `没找到 ${id} 的地址调用点（应为 \`${EXPECTED[id]}\`）：bundle 结构可能变了，这道核对要更新。` });
        } else if (found.unset || found.value !== EXPECTED[id]) {
            findings.push({
                level: 'error',
                message: `${found.fileName} 的 ${id} 地址是「${found.value}」，应为「${EXPECTED[id]}」：构建时没设 VITE_${id.toUpperCase()}_API_BASE，或设成了别的值。`,
            });
        }
    }
    return findings;
};

/** 核对不通过就抛错，让构建停在本地。`apiBase` 为空时只核对平台地址。 */
export const assertBundleCarriesGateway = async (distDir, apiBase) => {
    const findings = await inspectStaticBundle(distDir, apiBase);
    const errors = findings.filter(finding => finding.level === 'error');
    if (errors.length) {
        throw new Error(['CloudBase 部署产物的接口地址核对未通过：', ...errors.map(error => `- ${error.message}`)].join('\n'));
    }
};
