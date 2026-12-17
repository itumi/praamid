// Patches http-proxy to use Object.assign instead of the deprecated util._extend
const fs = require('fs');
const files = [
  'node_modules/http-proxy/lib/http-proxy/common.js',
  'node_modules/http-proxy/lib/http-proxy/index.js',
];
files.forEach(file => {
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace(/require\('util'\)\._extend/g, 'Object.assign');
  if (before !== after) {
    fs.writeFileSync(file, after);
    console.log('patched', file);
  }
});
