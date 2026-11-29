'use strict';

// Upload independent batches so completed content remains reusable if a short
// lived Pages asset token expires. This command cannot publish a deployment.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const source = path.resolve(process.argv[2] || 'pages-dist');
const cli = path.resolve(process.argv[3] || 'work/upload-tool/node_modules/wrangler/wrangler-dist/cli.js');
const planOnly = process.argv.includes('--plan');
const maxBytes = 2 * 1024 ** 3;
const maxFiles = 1024;
const files = [];
function visit(folder) {
  for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
    const absolute = path.join(folder, item.name);
    if (item.isDirectory()) visit(absolute);
    else if (item.isFile()) {
      const relative = path.relative(source, absolute);
      if (['_headers', '_redirects', '_routes.json'].includes(relative)) continue;
      files.push({ absolute, relative, bytes: fs.statSync(absolute).size });
    } else throw new Error('Unexpected non-file entry in prepared package');
  }
}
visit(source);
files.sort((a, b) => b.bytes - a.bytes || a.relative.localeCompare(b.relative));
const batches = [];
let batch = [], bytes = 0;
for (const file of files) {
  if (file.bytes > maxBytes) throw new Error('Asset exceeds batch size');
  if (batch.length && (bytes + file.bytes > maxBytes || batch.length >= maxFiles)) {
    batches.push({ files: batch, bytes });
    batch = []; bytes = 0;
  }
  batch.push(file); bytes += file.bytes;
}
if (batch.length) batches.push({ files: batch, bytes });
console.log(JSON.stringify({ files: files.length, bytes: files.reduce((sum, f) => sum + f.bytes, 0),
  batches: batches.map((b) => ({ files: b.files.length, bytes: b.bytes })) }));
if (planOnly) process.exit(0);
if (!fs.existsSync(cli)) throw new Error('Install the pinned Wrangler CLI first');
const jwt = process.env.CF_PAGES_UPLOAD_JWT;
if (!jwt) throw new Error('A temporary Pages asset token is required');
const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
if (!Number.isFinite(claims.exp)) throw new Error('Asset token has no expiry');
const staging = path.resolve('work/pages-upload-batches');
if (staging === source || source.startsWith(staging + path.sep) || staging.startsWith(source + path.sep)) {
  throw new Error('Staging and source must be separate');
}
if (fs.existsSync(staging)) throw new Error('Use a fresh disposable runner for an upload');
fs.mkdirSync(staging, { recursive: true });
for (let i = 0; i < batches.length; i++) {
  if (claims.exp * 1000 < Date.now() + 120000) {
    console.error('Temporary token is near expiry. Completed batches are cached; retry with a new token.');
    process.exit(75);
  }
  const target = path.join(staging, String(i));
  fs.mkdirSync(target);
  for (const file of batches[i].files) {
    const output = path.join(target, file.relative);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.linkSync(file.absolute, output);
  }
  console.log(`Uploading batch ${i + 1}/${batches.length} (${batches[i].files.length} files)`);
  const result = spawnSync(process.execPath, [cli, 'pages', 'project', 'upload', target], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
console.log('All verified asset batches uploaded and registered.');
