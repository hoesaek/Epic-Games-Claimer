// Builds the portable app: one executable (Node "single executable application") plus, on
// Windows, the notification area icon compiled with the C# compiler that ships with Windows.
// Usage: npm ci && npm run build      (result in dist/)
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTray } from './tray.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const windows = process.platform === 'win32';
const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform];
const name = `EpicGamesClaimer-${os}-${process.arch}`;
const dist = path.resolve(process.env.DIST_DIR || path.join(root, 'dist'));
const folder = path.join(dist, name);
const executable = path.join(folder, windows ? 'EpicGamesClaimer.exe' : 'EpicGamesClaimer');
// A short temporary path: Node's blob generator cannot read past Windows' 260 characters.
const work = await fs.mkdtemp(path.join(tmpdir(), 'egc-'));

await fs.rm(folder, { recursive: true, force: true });
await fs.mkdir(folder, { recursive: true });

// 1. Everything needed at run time, embedded as assets.
const assets = {};
let count = 0;
// Documentation, typings, tests and the web UIs of Playwright's debugging tools are never loaded.
const unused = /\.(md|d\.ts|cs)$|^src\/tray\/.*\.exe$|^node_modules\/playwright-core\/(types|lib\/vite)(\/|$)/;
async function add(relative, source = path.join(root, relative)) {
    if (unused.test(relative)) return;
    if ((await fs.stat(source)).isDirectory()) {
        for (const entry of await fs.readdir(source)) await add(path.posix.join(relative, entry));
    } else {
        const copy = path.join(work, String(count++));
        await fs.copyFile(source, copy);
        assets[relative] = copy;
    }
}
for (const entry of ['package.json', 'src', 'node_modules/playwright-core']) await add(entry);
if (windows) {
    const tray = buildTray();
    const copy = path.join(work, 'tray.exe');
    await fs.copyFile(tray, copy);
    assets['tray/EpicGamesClaimerTray.exe'] = copy;
}
const launcher = path.join(work, 'launch.cjs');
await fs.writeFile(launcher, "module.exports = (fail) => import('./src/index.js').catch(fail);\n");
assets['launch.cjs'] = launcher;

const hash = crypto.createHash('sha256').update(process.version);
for (const key of Object.keys(assets).sort()) hash.update(key).update(await fs.readFile(assets[key]));
const buildId = path.join(work, 'build-id');
await fs.writeFile(buildId, hash.digest('hex').slice(0, 16));
assets['build-id'] = buildId;

// 2. Generate the blob and inject it into a copy of the Node binary.
const config = path.join(work, 'sea.json');
const blob = path.join(work, 'sea.blob');
await fs.writeFile(config, JSON.stringify({
    main: path.join(root, 'scripts', 'sea-boot.cjs'),
    output: blob,
    disableExperimentalSEAWarning: true,
    assets,
}));
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });
await fs.copyFile(process.execPath, executable);
await fs.chmod(executable, 0o755);
if (process.platform === 'darwin') execFileSync('codesign', ['--remove-signature', executable]);
const { inject } = createRequire(path.join(root, 'package.json'))('postject');
await inject(executable, 'NODE_SEA_BLOB', await fs.readFile(blob), {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    machoSegmentName: 'NODE_SEA',
});
if (process.platform === 'darwin') execFileSync('codesign', ['--sign', '-', executable]);

// Windows: mark the executable as a windowed program, so that it runs without a console.
if (windows) {
    const file = await fs.open(executable, 'r+');
    try {
        const read = async (length, position) => {
            const buffer = Buffer.alloc(length);
            await file.read(buffer, 0, length, position);
            return buffer;
        };
        const header = (await read(4, 0x3c)).readUInt32LE(0);
        if ((await read(4, header)).toString('latin1') !== 'PE\0\0') throw new Error('en-tête PE introuvable');
        // Optional header: after the signature (4 bytes) and the file header (20); Subsystem is at +68.
        await file.write(Buffer.from([2, 0]), 0, 2, header + 24 + 68); // IMAGE_SUBSYSTEM_WINDOWS_GUI
    } finally {
        await file.close();
    }
}

// 3. Package.
await fs.copyFile(path.join(root, 'scripts', 'portable', 'LISEZMOI.txt'), path.join(folder, 'LISEZMOI.txt'));
await fs.copyFile(path.join(root, 'scripts', 'portable', 'env.example'), path.join(folder, '.env.example'));
await fs.rm(work, { recursive: true, force: true });
const archive = path.join(dist, windows ? `${name}.zip` : `${name}.tar.gz`);
await fs.rm(archive, { force: true });
if (windows) execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-a', '-cf', archive, '-C', dist, name]);
else execFileSync('tar', ['-czf', archive, '-C', dist, name]);
console.log(`\nExécutable : ${executable}\nArchive    : ${archive}`);
