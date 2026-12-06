import { afterEach, describe, expect, it, vi } from 'vitest';
import { getWebAiProvider, resolveWebApiBase, resolveWebApiUrl } from '../../../src/services/runtimeConfig';

// 当前文件：验证 Docker Web 运行时配置优先级和 provider 归一化。

describe('getWebAiProvider', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    it('prefers the Docker runtime provider', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { aiProvider: 'openai' },
        });

        expect(getWebAiProvider()).toBe('openai');
    });

    it('accepts the Docker gemini provider', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { aiProvider: 'gemini' },
        });

        expect(getWebAiProvider()).toBe('gemini');
    });

    it('defaults to gemini without runtime configuration', () => {
        vi.stubGlobal('window', {});

        expect(getWebAiProvider()).toBe('gemini');
    });

    it('keeps relative paths when no apiBase is configured', () => {
        vi.stubGlobal('window', { __FOLIA_RUNTIME_CONFIG__: {} });

        expect(resolveWebApiUrl('/api/health')).toBe('/api/health');
        expect(resolveWebApiBase('/kugou')).toBe('/kugou');
    });

    it('treats an empty runtime apiBase as unset and keeps the build-time address', () => {
        // 旧版 prepare-static.mjs 在没设 FOLIA_API_BASE 时会写出 apiBase: ""，已部署的
        // runtime-config.js 仍可能带着它，不能让它盖掉 VITE_API_BASE 编进 bundle 的网关地址。
        vi.stubEnv('VITE_API_BASE', 'https://gateway.example.com');
        vi.stubGlobal('window', { __FOLIA_RUNTIME_CONFIG__: { apiBase: '   ' } });

        expect(resolveWebApiUrl('/api/health')).toBe('https://gateway.example.com/api/health');
        expect(resolveWebApiBase('/netease')).toBe('https://gateway.example.com/netease');
    });

    it('sends same-origin paths to the configured gateway', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { apiBase: 'https://gateway.example.com/' },
        });

        expect(resolveWebApiUrl('/api/health')).toBe('https://gateway.example.com/api/health');
        expect(resolveWebApiBase('/kugou')).toBe('https://gateway.example.com/kugou');
    });

    it('leaves an absolute platform address alone', () => {
        vi.stubGlobal('window', {
            __FOLIA_RUNTIME_CONFIG__: { apiBase: 'https://gateway.example.com' },
        });

        expect(resolveWebApiBase('https://kugou.example.com/')).toBe('https://kugou.example.com');
    });
});
