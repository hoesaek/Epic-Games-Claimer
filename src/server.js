// Local web server: the dashboard page, its JSON routes, the live log, the polls of the
// notification area icon, and the one-click links (/go/...). Listens on 127.0.0.1 only.
import fs from 'node:fs/promises';
import http from 'node:http';

const PAGE = new URL('./public/index.html', import.meta.url);
export const APP_ID = 'epic-games-claimer';

/**
 * `routes`: { 'GET /api/status': handler, 'POST /api/claim': handler, ... }. A handler gets
 * (searchParams, body) and returns the JSON to send ({ status, body } to pick the code).
 * `redirect(key)` resolves a one-click link to the store page, or null.
 */
export function createServer({ routes, redirect, log }) {
    const clients = new Set();
    const send = (response, data) => response.write(`data: ${JSON.stringify(data)}\n\n`);
    const json = (response, code, body) => {
        response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify(body));
    };
    const readBody = (request) => new Promise((resolve, reject) => {
        let data = '';
        request.setEncoding('utf8');
        request.on('data', (chunk) => {
            data += chunk;
            if (data.length > 100_000) request.destroy();
        });
        request.on('end', () => {
            try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('JSON invalide')); }
        });
        request.on('error', reject);
    });

    const server = http.createServer(async (request, response) => {
        try {
            const { pathname, searchParams } = new URL(request.url, 'http://localhost');
            // Another site in the browser could aim at 127.0.0.1: only accept our own host.
            const host = (request.headers.host ?? '').replace(/:\d+$/, '');
            if (!['127.0.0.1', 'localhost'].includes(host)) return json(response, 403, { error: 'hôte refusé' });
            if (pathname === '/api/health') return json(response, 200, { ok: true, app: APP_ID });

            if (request.method === 'GET' && pathname.startsWith('/go/')) {
                const target = await redirect(decodeURIComponent(pathname.slice(4)));
                if (!target) return json(response, 404, { error: 'lien inconnu' });
                response.writeHead(302, { location: target, 'cache-control': 'no-store' });
                return response.end();
            }
            if (request.method === 'GET' && pathname === '/') {
                response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-frame-options': 'DENY' });
                return response.end(await fs.readFile(PAGE));
            }
            if (request.method === 'GET' && pathname === '/api/events') {
                response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
                send(response, { reset: true });
                for (const entry of log.backlog()) send(response, { log: entry });
                clients.add(response);
                return request.on('close', () => clients.delete(response));
            }

            const handler = routes[`${request.method} ${pathname}`];
            if (!handler) return json(response, 404, { error: 'introuvable' });
            if (request.method === 'POST' && request.headers['x-requested-with'] !== 'dashboard') {
                // A custom header cannot be sent cross-site without CORS approval: blocks CSRF.
                return json(response, 403, { error: 'requête refusée' });
            }
            const body = request.method === 'POST' ? await readBody(request) : undefined;
            const result = await handler(searchParams, body);
            if (result && typeof result === 'object' && 'status' in result && 'body' in result) return json(response, result.status, result.body);
            return json(response, 200, result ?? { ok: true });
        } catch (error) {
            if (!response.headersSent) json(response, 400, { error: error.message });
            else response.end();
        }
    });

    log.subscribe((entry) => clients.forEach((client) => send(client, { log: entry })));
    return {
        server,
        /** Tells open dashboards that something changed (they reload the status). */
        changed: () => clients.forEach((client) => send(client, { changed: true })),
    };
}
