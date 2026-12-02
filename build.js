const fs = require('fs');
const esbuild = require('esbuild');
const { version } = require('./app/package.json');
const relays = process.env.TEST_RELAYS;
const define = { APP_VERSION: JSON.stringify(process.env.TEST_VERSION || version) };
if (relays) define.TEST_RELAYS = relays;
if (process.env.TEST_LONELY) define.TEST_LONELY = process.env.TEST_LONELY;
const js = esbuild.buildSync({ entryPoints: ['src/app.js'], bundle: true, write: false, format: 'iife', minify: true, charset: 'utf8',
  define, loader: { '.svg': 'text', '.woff2': 'dataurl' } }).outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = fs.readFileSync('src/theme.css', 'utf8');
const html = fs.readFileSync('src/page.html', 'utf8')
  .replace('/*CSS*/', () => css)
  .replace('/*JS*/', () => js);
fs.writeFileSync(relays ? 'dist/test.html' : 'app/index.html', html);
