import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FoliumSourceErrorCode } from '@folia/folium';
import {
    createKugouSessionRefresh,
    KUGOU_SESSION_REFRESH_INTERVAL_MS,
} from '../../../sources/kugou/core/kugouSessionRefresh';
import { createWebKugouTransport } from '../../../sources/kugou/core/kugouTransport';

// test/unit/onlineMusic/kugouSessionRefresh.test.ts
// Verifies periodic KuGou web token renewal, race protection on logout/switch, and timer cleanup.

const makePageStore = (initial: Record<string, string>) => {
    const data = new Map<string, string>(Object.entries(initial));
    return {
        data,
        store: {
            get: (key: string) => data.get(key) ?? null,
            set: (key: string, value: string | null) => {
                if (value === null) data.delete(key);
                else data.set(key, value);
            },
            keys: () => Array.from(data.keys()),
        },
    };
};

describe('KuGou web session refresh', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-30T00:00:00Z'));
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('rotates the stored web token on /login/token and guards against logout race', async () => {
        const { data, store } = makePageStore({
            userid: '10001',
            token: 'old-token',
            dfid: 'dfid-1',
        });
        let resolveFetch!: (value: Response) => void;
        vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { resolveFetch = resolve; })));

        const transport = createWebKugouTransport(
            {
                call: vi.fn(),
                error: (code: FoliumSourceErrorCode, message: string) => Object.assign(new Error(message), { code }),
                pageStore: () => store,
            },
            { apiBase: 'https://example.invalid/kugou', md5: () => '0', relayUrl: (url: string) => url },
        );

        const first = transport.request('login_token', { userid: '10001', token: 'old-token' });
        resolveFetch(Response.json({ status: 1, data: { token: 'new-token', userid: '10001' } }));
        await first;
        expect(data.get('token')).toBe('new-token');
        expect(data.get('userid')).toBe('10001');

        const second = transport.request('login_token', { userid: '10001', token: 'new-token' });
        transport.forgetAccount();
        resolveFetch(Response.json({ status: 1, data: { token: 'stale-token', userid: '10001' } }));
        await second;
        expect(data.get('token')).toBeUndefined();
    });

    it('refreshes on interval and stops on 20018 expiry', async () => {
        const requestKugou = vi.fn()
            .mockResolvedValueOnce({ status: 1, data: { token: 'rotated-1' } })
            .mockResolvedValueOnce({ status: 0, error_code: 20018 });
        const refresher = createKugouSessionRefresh(
            { runtime: 'web', userId: () => '10001', sessionToken: () => 'tok-1' },
            requestKugou,
        );

        refresher.keepFresh();
        await vi.advanceTimersByTimeAsync(0);
        expect(requestKugou).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(KUGOU_SESSION_REFRESH_INTERVAL_MS);
        expect(requestKugou).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(KUGOU_SESSION_REFRESH_INTERVAL_MS);
        expect(requestKugou).toHaveBeenCalledTimes(2);
        refresher.stop();
    });
});
