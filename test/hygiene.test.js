// -----------------------------------------------------------------------------
// The texts of the repository and the versions: what the store and the users
// read must be clean UTF-8, never claim an encryption, and the four version
// fields must agree without being written into a test or the code.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { PUBLISHED_QUALITY, STALE_AFTER, USER_AGENT } from '../src/constants.js';
import { FEATURE_DEFS, deviceOf } from '../src/model.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKIP = new Set(['node_modules', '.git']);
const TEXT = /\.(js|mjs|json|md|yml|yaml)$|^(Dockerfile|LICENSE|\.\w+ignore)$/;

function textFiles(dir = ROOT) {
  const files = [];
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files.push(...textFiles(path));
    else if (TEXT.test(name)) files.push(path);
  }
  return files;
}

// Built from strings: the characters stay out of the source.
const MOJIBAKE = new RegExp(
  '\\u00c3[\\u0080-\\u00bf]|\\u00e2\\u20ac|\\u00c2[\\u00a0-\\u00bf]|\\ufffd',
);
const CONTROL_CODES = [...Array(32).keys(), 127].filter((code) => ![9, 10, 13].includes(code));
const hasControl = (text) => [...text].some((char) => CONTROL_CODES.includes(char.charCodeAt(0)));

const manifest = JSON.parse(readFileSync(join(ROOT, 'gladys-assistant-integration.json'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));

test('every text file is UTF-8 without BOM, mojibake nor control bytes', () => {
  const files = textFiles();
  assert.ok(files.length > 20);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const file of files) {
    const name = relative(ROOT, file);
    const bytes = readFileSync(file);
    const text = decoder.decode(bytes);
    assert.ok(!(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf), `${name}: BOM`);
    assert.doesNotMatch(text, MOJIBAKE, `${name}: mojibake`);
    assert.ok(!hasControl(text), `${name}: control byte`);
  }
});

test('no text claims an encryption the integration does not do', () => {
  const pattern = /\bchiffr|\bencrypt|\bcrypté/i;
  for (const file of textFiles()) {
    const name = relative(ROOT, file);
    if (name === 'LICENSE' || name.startsWith('test/')) continue;
    assert.doesNotMatch(readFileSync(file, 'utf8'), pattern, name);
  }
});

test('the four versions agree, as semver, and are read rather than written', () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(manifest.docker_image, `ghcr.io/lm1lc3n7/${pkg.name}:${pkg.version}`);
  // The User-Agent follows package.json, never a version written in src/.
  assert.equal(USER_AGENT, `${pkg.name}/${pkg.version} (+https://github.com/LM1LC3N7/${pkg.name})`);
  for (const file of textFiles(join(ROOT, 'src'))) {
    assert.ok(!readFileSync(file, 'utf8').includes(`'${pkg.version}'`), relative(ROOT, file));
  }
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
});

test('the manifest: name of 30 characters at most, no secret default, no gladys_ key', () => {
  assert.ok(manifest.name.length <= 30, manifest.name);
  for (const field of manifest.config_schema) {
    assert.ok(!field.key.startsWith('gladys_'), field.key);
    if (field.secret || field.type === 'password') {
      assert.equal(field.default, undefined, `${field.key} has a default`);
    }
  }
});

test('every published supported_options follows the core rules (none published today)', () => {
  const require = createRequire(import.meta.url);
  let normalize = null;
  try {
    normalize = require(
      join(process.env.HOME ?? '', 'code/Gladys/server/utils/normalizeSupportedOptions.js'),
    );
  } catch {
    // The core clone is not there (CI): the rules below stand alone.
  }
  const device = deviceOf(createFakeGladys(), 'a', 'A', new Set(FEATURE_DEFS.keys()));
  for (const feature of device.features) {
    const options = feature.supported_options;
    if (options === undefined) continue;
    assert.ok(Array.isArray(options), feature.external_id);
    const values = new Set();
    for (const option of options) {
      assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
      assert.equal(typeof option.label, 'string');
      assert.equal(option.label, option.label.trim());
      assert.ok(option.label.length > 0);
      assert.ok(Number.isInteger(option.value) || typeof option.value === 'string');
      assert.ok(!values.has(String(option.value)));
      values.add(String(option.value));
    }
    normalize?.normalizeSupportedOptions?.(options, feature);
  }
});

test('the units are the ones the core lists for the level sensor category', () => {
  let byCategory = null;
  try {
    const require = createRequire(import.meta.url);
    byCategory = require(
      join(process.env.HOME ?? '', 'code/Gladys/server/utils/constants.js'),
    ).DEVICE_FEATURE_UNITS_BY_CATEGORY;
  } catch {
    // No core clone (CI).
  }
  for (const def of FEATURE_DEFS.values()) {
    if (!def.unit) continue;
    assert.equal(def.unit, 'cm');
    if (byCategory) assert.ok(byCategory[def.category].includes(def.unit));
  }
});

test('the docs say what the code does: freshness, licence, marks, limits', () => {
  const read = (f) => readFileSync(join(ROOT, f), 'utf8');
  const hours = STALE_AFTER / 3_600_000;
  const en = read('docs/en.md');
  const fr = read('docs/fr.md');
  const readme = read('README.md');
  const notices = read('THIRD_PARTY_NOTICES.md');
  assert.match(en, new RegExp(`older than \\*\\*${hours} hours\\*\\*`));
  assert.match(fr, new RegExp(`plus de \\*\\*${hours} heures\\*\\*`));
  assert.match(readme, new RegExp(`older than ${hours} hours`));
  for (const text of [en, fr, readme, notices]) {
    assert.match(text, /CC0/);
    assert.match(text, /Public Domain Mark 1\.0/);
    assert.doesNotMatch(text, /belong to the State|appartiennent à l'État/);
  }
  assert.match(en, /are or may be protected/);
  assert.match(fr, /sont ou peuvent être des noms ou\s+marques protégés/);
  // The limits the review found missing.
  assert.match(en, /only a forecast of the water level\s+and no measurement/);
  assert.match(fr, /n'ont qu'une prévision de hauteur/);
  assert.match(en, /about 42\s+hours ahead/);
  assert.match(fr, /environ 42 heures/);
  for (const code of PUBLISHED_QUALITY) assert.match(en, new RegExp(`\`${code}\``));
});
