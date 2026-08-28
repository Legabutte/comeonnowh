#!/usr/bin/env node
/* Bundle the app into a single self-contained HTML file.
 * Usage: node build.js  →  dist/forecast-studio.html
 */
'use strict';
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, 'src');
const OUT_DIR = path.join(__dirname, 'dist');
const OUT = path.join(OUT_DIR, 'forecast-studio.html');
// Artifact hosting wraps the file in its own <!doctype>/<head>/<body>, so that
// variant carries only the page content.
const OUT_ARTIFACT = path.join(OUT_DIR, 'forecast-studio.artifact.html');

// Load order is a dependency order: the feature extractor and the booster must
// exist before the meta-learner defines itself, and the trained weights must
// load last of all, since installing them calls into it.
const JS_FILES = [
  '00-core.js', '10-xlsx.js', '20-data.js', '30-stats.js', '32-features.js',
  '35-gbm.js', '36-boost.js', '40-models.js', '37-fforma.js', '38-fforma-model.js',
  '45-hierarchy.js', '50-select.js', '60-insights.js', '70-charts.js', '80-app.js'
];

let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(SRC, 'css', 'app.css'), 'utf8');

// Function replacers throughout: a literal `$$` inside the replacement string
// would otherwise be collapsed to `$` by String.prototype.replace.
html = html.replace(/[ \t]*<link rel="stylesheet" href="css\/app\.css">\n/,
  () => '<style>\n' + css + '\n</style>\n');

const js = JS_FILES.map(function (f) {
  return '/* ===== ' + f + ' ===== */\n' + fs.readFileSync(path.join(SRC, 'js', f), 'utf8');
}).join('\n');

// Replace the script tags with one inline block.
html = html.replace(/[ \t]*<script src="js\/[^"]+"><\/script>\n/g, '');
html = html.replace('</body>', () => '<script>\n' + js + '\n</script>\n</body>');

if (/<script[^>]*\ssrc=/.test(html)) throw new Error('External script reference survived bundling.');
if (html.indexOf('$$') === -1 && js.indexOf('$$') !== -1) throw new Error('Bundling mangled a `$$` sequence.');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT, html);

// --- artifact variant: title, styles, markup and script, with no document shell
const bodyMatch = /<body>\n?([\s\S]*?)\n?<\/body>/.exec(html);
const styleMatch = /<style>[\s\S]*?<\/style>/.exec(html);
const titleMatch = /<title>[\s\S]*?<\/title>/.exec(html);
if (!bodyMatch || !styleMatch || !titleMatch) throw new Error('Could not slice the document for the artifact build.');
const artifact = [titleMatch[0], styleMatch[0], bodyMatch[1]].join('\n');
// Word boundaries matter: <header> and <thead> must not read as a shell tag.
if (/<!doctype\b|<html\b|<head\b|<body\b/i.test(artifact)) throw new Error('Artifact build still contains a document shell.');
fs.writeFileSync(OUT_ARTIFACT, artifact);

const kb = (Buffer.byteLength(html) / 1024).toFixed(0);
console.log('Built ' + path.relative(process.cwd(), OUT) + '  (' + kb + ' KB, no external requests)');
console.log('Built ' + path.relative(process.cwd(), OUT_ARTIFACT) +
  '  (' + (Buffer.byteLength(artifact) / 1024).toFixed(0) + ' KB, artifact variant)');
