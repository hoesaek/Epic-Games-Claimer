// Entry point baked into the portable executable: unpacks the app next to it, then starts it.
const fs = require('node:fs');
const path = require('node:path');
const sea = require('node:sea');
const { createRequire } = require('node:module');

function fail(error) {
    console.error(error);
    setTimeout(() => process.exit(1), 30_000); // leave time to read it before the window closes
}

try {
    const home = path.dirname(process.execPath);
    const runtime = path.join(home, 'data', 'runtime');
    const target = path.join(runtime, sea.getAsset('build-id', 'utf8'));
    const marker = path.join(target, '.complete');

    if (!fs.existsSync(marker)) {
        fs.rmSync(runtime, { recursive: true, force: true }); // drop older versions
        for (const key of sea.getAssetKeys()) {
            if (key === 'build-id') continue;
            const file = path.join(target, key);
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, Buffer.from(sea.getRawAsset(key)));
        }
        fs.writeFileSync(marker, '');
    }

    process.env.APP_HOME = home;
    // The embedded script can only load built-ins; a file on disk loads normally.
    createRequire(path.join(target, 'launch.cjs'))('./launch.cjs')(fail);
} catch (error) {
    fail(error);
}
