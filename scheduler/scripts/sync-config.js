'use strict';
/**
 * Cloud Functions uploads only functions/, so ../scheduler.config.json would not exist at runtime.
 * firebase.json runs this before every deploy; it copies the config next to the code.
 * The copy is git-ignored and regenerated at every deploy.
 */
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'scheduler.config.json');
const dst = path.join(__dirname, '..', 'functions', 'scheduler.config.json');
const raw = fs.readFileSync(src, 'utf8');
JSON.parse(raw); // fail the deploy on a broken config instead of at runtime
fs.writeFileSync(dst, raw);
console.log(`sync-config: ${src} -> ${dst}`);
