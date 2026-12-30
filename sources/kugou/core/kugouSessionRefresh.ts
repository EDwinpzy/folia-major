import type { KugouOperation, KugouParams, KugouTransport } from './kugouTransport';

// sources/kugou/core/kugouSessionRefresh.ts
// Periodic keep-alive for KuGou web sessions via /login/token: runs on a 6-hour interval and on
// foreground/network recovery so long-idle tabs rotate tokens before KuGou rejects them with 20018.

export const KUGOU_SESSION_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type KugouSessionRefresher = {
    keepFresh: () => void;
    refreshNow: () => Promise<void>;
    stop: () => void;
};

export const createKugouSessionRefresh = (
    transport: Pick<KugouTransport, 'runtime' | 'userId' | 'sessionToken'>,
    requestKugou: <T = any>(operation: KugouOperation, params?: KugouParams) => Promise<T>,
    intervalMs = KUGOU_SESSION_REFRESH_INTERVAL_MS,
): KugouSessionRefresher => {
    let timer: ReturnType<typeof setInterval> | null = null;
    let listenersAttached = false;
    let lastSuccessAt = 0;
    let lastAttemptAt = 0;
    let running: Promise<void> | null = null;
    let routeMissing = false;

    const hasSession = (): boolean => (
        transport.runtime === 'web'
        && Boolean(transport.userId().trim())
        && Boolean(transport.sessionToken()?.trim())
    );

    const isDue = (): boolean => {
        const reference = Math.max(lastSuccessAt, lastAttemptAt);
        return reference === 0 || (Date.now() - reference) >= intervalMs;
    };

    const refreshOnce = async (): Promise<void> => {
        if (routeMissing || !hasSession()) return;
        const userId = transport.userId().trim();
        const token = transport.sessionToken()?.trim() || '';
        if (!userId || !token) return;
        lastAttemptAt = Date.now();
        try {
            const response = await requestKugou<any>('login_token', { userid: userId, token });
            const body = response?.data ?? response;
            const status = Number(response?.status ?? body?.status ?? 0);
            const errorCode = Number(response?.error_code ?? response?.errcode ?? body?.error_code ?? body?.errcode ?? 0);
            if (errorCode === 152 || errorCode === 20018) {
                stop();
                console.warn('[KugouProvider] session-refresh:expired', { errorCode });
                return;
            }
            if (status === 1 || (typeof body?.token === 'string' && body.token.trim())) {
                lastSuccessAt = Date.now();
                console.info('[KugouProvider] session-refresh:ok');
            }
        } catch (error) {
            const code = (error as { code?: string; details?: { status?: number; errorCode?: number } } | null)?.code;
            const details = (error as { details?: { status?: number; errorCode?: number } } | null)?.details;
            if (code === 'unsupported' || details?.status === 404) {
                routeMissing = true;
                stop();
                return;
            }
            if (code === 'auth-required' || details?.errorCode === 152 || details?.errorCode === 20018) {
                stop();
                console.warn('[KugouProvider] session-refresh:auth-required', error);
                return;
            }
            console.warn('[KugouProvider] session-refresh:failed', error);
        }
    };

    const refreshNow = (): Promise<void> => {
        running ??= refreshOnce().finally(() => { running = null; });
        return running;
    };

    const triggerIfDue = (): void => {
        if (!hasSession()) {
            stop();
            return;
        }
        if (isDue()) void refreshNow();
    };

    const handleVisibilityChange = (): void => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            triggerIfDue();
        }
    };

    const handleOnline = (): void => {
        triggerIfDue();
    };

    const detachListeners = (): void => {
        if (!listenersAttached) return;
        listenersAttached = false;
        if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
        if (typeof window !== 'undefined') {
            window.removeEventListener('online', handleOnline);
        }
    };

    const stop = (): void => {
        if (timer) clearInterval(timer);
        timer = null;
        detachListeners();
        lastSuccessAt = 0;
        lastAttemptAt = 0;
    };

    const keepFresh = (): void => {
        if (routeMissing || !hasSession()) return;
        if (!timer) {
            timer = setInterval(triggerIfDue, intervalMs);
        }
        if (!listenersAttached) {
            listenersAttached = true;
            if (typeof document !== 'undefined') {
                document.addEventListener('visibilitychange', handleVisibilityChange);
            }
            if (typeof window !== 'undefined') {
                window.addEventListener('online', handleOnline);
            }
        }
        if (isDue()) void refreshNow();
    };

    return { keepFresh, refreshNow, stop };
};
