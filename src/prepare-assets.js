'use strict';
// Precompress the large engine once, not once per student HTTP request.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const source = path.join(__dirname, 'public', 'index.wasm');
const target = source + '.gz';
if (fs.existsSync(source) && (!fs.existsSync(target) || fs.statSync(target).mtimeMs < fs.statSync(source).mtimeMs)) {
    fs.writeFileSync(target, zlib.gzipSync(fs.readFileSync(source), { level: 9 }));
    console.log('Prepared compressed WebAssembly asset.');
}
