// 当前文件：读后端接口地址与 AI 服务商：先看部署注入的运行时配置，没有就用 Vite 构建变量。

export type WebAiProvider = 'gemini' | 'openai';

const normalizeAiProvider = (value: unknown): WebAiProvider => (
    value === 'openai' ? 'openai' : 'gemini'
);

const trimTrailingSlash = (value: string): string => value.replace(/\/+$/, '');

/**
 * 后端接口的部署地址，空串表示同源。
 *
 * CloudBase 的静态托管默认域名不能挂函数路由，而网关默认域名在浏览器导航时会被平台的
 * 访问提示中间页拦下，所以页面留在静态域名、接口走网关的绝对地址。CloudBase 构建同时把地址
 * 由 `VITE_API_BASE` 编进 bundle：runtime-config.js 是上传前才生成的，漏生成或没更新时不能
 * 只剩空串。Docker gateway 注入的 runtime-config.js 仍然优先（地址可以热改）。
 *
 * 运行时值是空串时按「没配置」处理，继续用构建期地址：旧版 prepare-static.mjs 在没设
 * FOLIA_API_BASE 时会写出 `apiBase: ""`，若把它当成有效值，就会盖掉 bundle 里的网关地址，
 * /api、/kugou、/netease 全部落回静态域名 404。现在 prepare-static.mjs 不再写空项，但已部署的
 * 旧 runtime-config.js 仍可能带着它。
 */
export const getWebApiBase = (): string => {
    if (typeof window !== 'undefined') {
        const runtimeValue = window.__FOLIA_RUNTIME_CONFIG__?.apiBase;
        if (typeof runtimeValue === 'string') {
            const trimmed = trimTrailingSlash(runtimeValue.trim());
            if (trimmed) return trimmed;
        }
    }

    return trimTrailingSlash(String(import.meta.env.VITE_API_BASE || '').trim());
};

/** 把同源路径接到接口地址上；apiBase 为空时保持相对路径。 */
export const resolveWebApiUrl = (path: string): string => {
    const base = getWebApiBase();
    return base ? `${base}${path.startsWith('/') ? path : `/${path}`}` : path;
};

/** 平台接口地址：配置为同源路径时改走 apiBase 指向的网关。 */
export const resolveWebApiBase = (configured: string): string => {
    const base = configured.trim().replace(/\/+$/, '');
    if (!base) return '';
    return base.startsWith('/') ? `${getWebApiBase()}${base}` : base;
};

export const getWebAiProvider = (): WebAiProvider => {
    if (typeof window !== 'undefined') {
        const runtimeValue = window.__FOLIA_RUNTIME_CONFIG__?.aiProvider;
        if (runtimeValue) return normalizeAiProvider(runtimeValue);
    }

    return normalizeAiProvider(import.meta.env.VITE_AI_PROVIDER);
};
