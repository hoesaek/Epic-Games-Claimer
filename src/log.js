// Log file (rotated at 2 MB) plus the last lines kept in memory for the dashboard.
import fs from 'node:fs';

const LEVELS = ['DEBUG', 'INFO', 'SUCCESS', 'WARNING', 'ERROR'];

export function createLog({ file, keep = 300, echo = false } = {}) {
    const backlog = [];
    const listeners = new Set();
    let size = 0;
    if (file) {
        try { size = fs.statSync(file).size; } catch { /* new file */ }
    }

    function write(line) {
        if (!file) return;
        try {
            if (size > 2 * 1024 * 1024) {
                fs.renameSync(file, `${file}.old`);
                size = 0;
            }
            fs.appendFileSync(file, `${line}\n`);
            size += Buffer.byteLength(line) + 1;
        } catch { /* a full disk must not stop the app */ }
    }

    function log(level, message) {
        if (!LEVELS.includes(level)) level = 'INFO';
        const now = new Date();
        const entry = { time: now.toISOString(), level, message: String(message) };
        const day = now.toLocaleDateString('sv-SE');
        const clock = now.toLocaleTimeString('fr-FR');
        write(`${day} ${clock} [${level}] ${entry.message}`);
        if (echo) console.log(`[${clock}] [${level}] ${entry.message}`);
        backlog.push(entry);
        if (backlog.length > keep) backlog.shift();
        for (const listener of listeners) listener(entry);
    }

    log.backlog = () => [...backlog];
    log.subscribe = (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    };
    return log;
}
