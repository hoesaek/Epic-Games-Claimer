// Dashboard: one static page, a few JSON routes and a live log stream.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';

const PAGE = new URL('./public/index.html', import.meta.url);
const ACTIONS = { '/api/claim': 'manual', '/api/resolve': 'resolve', '/api/claim-all': 'catalog' };
const LOG_BACKLOG = 200;

const digest = (value) => crypto.createHash('sha256').update(value).digest();

function authorized(request, password) {
    if (!password) return true;
    const [scheme, encoded = ''] = (request.headers.authorization || '').split(' ');
    if (scheme !== 'Basic') return false;
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const given = decoded.slice(decoded.indexOf(':') + 1);
    return crypto.timingSafeEqual(digest(given), digest(password));
}

/** `commands`: other POST routes, each returning the message shown to the user. */
export function createDashboard({ cfg, getStatus, getHistory, startRun, commands = {} }) {
    const clients = new Set();
    const backlog = [];

    const send = (response, data) => response.write(`data: ${JSON.stringify(data)}\n\n`);
    const broadcast = (data) => clients.forEach((client) => send(client, data));
    const json = (response, code, body) => {
        response.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify(body));
    };

    const server = http.createServer(async (request, response) => {
        try {
            const { pathname, searchParams } = new URL(request.url, 'http://localhost');
            // "app" lets a second launch recognise the instance already running.
            if (pathname === '/api/health') return json(response, 200, { ok: true, app: 'epic-games-claimer' });
            if (!authorized(request, cfg.dashboardPassword)) {
                response.writeHead(401, { 'www-authenticate': 'Basic realm="Epic Games Claimer", charset="UTF-8"' });
                return response.end('Authentification requise');
            }

            if (request.method === 'POST' && (ACTIONS[pathname] || commands[pathname])) {
                // A custom header cannot be sent cross-site without a CORS preflight: blocks CSRF.
                if (request.headers['x-requested-with'] !== 'dashboard') return json(response, 403, { success: false });
                if (commands[pathname]) return json(response, 200, { success: true, message: await commands[pathname](searchParams) });
                const started = startRun(ACTIONS[pathname]);
                return json(response, started ? 202 : 409, {
                    success: started,
                    message: started ? 'Lancé ! Suivez le journal.' : 'Une routine est déjà en cours.',
                });
            }
            if (request.method !== 'GET') return json(response, 405, { success: false });

            if (pathname === '/') {
                const html = await fs.readFile(PAGE);
                response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
                return response.end(html);
            }
            if (pathname === '/api/status') return json(response, 200, getStatus());
            if (pathname === '/api/history') return json(response, 200, getHistory());
            if (pathname === '/api/logs/stream') {
                response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
                send(response, { reset: true });
                backlog.forEach((entry) => send(response, entry));
                send(response, { status: getStatus() });
                clients.add(response);
                return request.on('close', () => clients.delete(response));
            }
            return json(response, 404, { success: false });
        } catch (error) {
            console.error(error);
            if (!response.headersSent) json(response, 500, { success: false });
            else response.end();
        }
    });

    return {
        server,
        log(level, message) {
            const time = new Date().toLocaleTimeString('fr-FR');
            const entry = { level, msg: `[${time}] [${level}] ${message}` };
            console.log(entry.msg);
            backlog.push(entry);
            if (backlog.length > LOG_BACKLOG) backlog.shift();
            broadcast(entry);
        },
        publishStatus: () => broadcast({ status: getStatus() }),
    };
}
