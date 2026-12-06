import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

fs.mkdirSync('dist/js', { recursive: true });
fs.mkdirSync('dist/vendor', { recursive: true });

// 1. Minify JS modules 1-to-1 so relative ESM imports and filenames remain intact
const jsFiles = ['src/js/app.js', 'src/js/ipc.js', 'src/js/qr.js', 'src/js/state.js'];
await build({
  entryPoints: jsFiles,
  outdir: 'dist/js',
  bundle: false,
  minify: true,
  format: 'esm',
  target: ['es2022']
});

// 2. Minify CSS
await build({
  entryPoints: ['src/styles.css'],
  outfile: 'dist/styles.css',
  minify: true
});

// 3. Bundle & minify lightweight QR fallback decoder
await build({
  entryPoints: ['node_modules/qr/decode.js'],
  outfile: 'dist/vendor/qr-decode.js',
  bundle: true,
  format: 'esm',
  minify: true,
  target: ['es2022']
});

// 4. Compact HTML cleanly
const rawHtml = fs.readFileSync('src/index.html', 'utf8');
const compactHtml = rawHtml
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/>\s+</g, '><')
  .trim();
fs.writeFileSync('dist/index.html', compactHtml, 'utf8');

const totalBytes = fs
  .readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile())
  .reduce((sum, d) => sum + fs.statSync(path.join(d.parentPath, d.name)).size, 0);

console.log(`Built dist/ (${totalBytes} bytes / ${(totalBytes / 1024).toFixed(2)} KB)`);
