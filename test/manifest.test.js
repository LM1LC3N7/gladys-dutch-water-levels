// -----------------------------------------------------------------------------
// Consistency checks between `gladys-assistant-integration.json` and the
// code: handlers, defaults, store rules, and no brand where the integration
// names itself (the Rijkswaterstaat name stays in the source attribution).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ACTIONS } from '../src/constants.js';
import { DEFAULT_CONFIG } from '../src/config.js';
import { FEATURE_DEFS, deviceOf } from '../src/model.js';
import { wire } from '../src/wiring.js';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const manifest = JSON.parse(await read('../gladys-assistant-integration.json'));

test('every manifest action has a registered handler, and every handler is declared', () => {
  const registered = [];
  const gladys = new Proxy(
    {},
    {
      get: (_, name) => (name === 'onAction' ? (key) => registered.push(key) : () => undefined),
    },
  );
  wire(gladys, {}, { info() {}, error() {} });
  assert.deepEqual(registered.sort(), manifest.actions.map((a) => a.key).sort());
  assert.deepEqual(Object.values(ACTIONS).sort(), registered.sort());
});

test('config_schema defaults stay consistent with DEFAULT_CONFIG, and every key is known', () => {
  for (const field of manifest.config_schema) {
    if (field.type === 'section') continue;
    assert.ok(field.key in DEFAULT_CONFIG, field.key);
    assert.equal(DEFAULT_CONFIG[field.key], field.default, field.key);
    assert.ok(!field.key.startsWith('gladys_'), field.key);
  }
});

test('the read interval: 10 minutes at least (the measurement step)', () => {
  const field = manifest.config_schema.find((f) => f.key === 'poll_interval');
  assert.equal(field.min, 10);
  assert.equal(field.max, 60);
});

test('one shelf, one country, and the Gladys version that knows countries', () => {
  assert.deepEqual(manifest.categories, ['environment']);
  assert.deepEqual(manifest.countries, ['NL']);
  assert.equal(manifest.gladys_version, '>=5.3.0');
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.keywords, undefined);
});

test('section fields are purely presentational, their links https', () => {
  for (const section of manifest.config_schema.filter((f) => f.type === 'section')) {
    for (const key of ['required', 'default', 'placeholder']) {
      assert.equal(section[key], undefined, `${section.key}.${key}`);
    }
    for (const link of section.links ?? []) assert.match(link.url, /^https:\/\//);
  }
});

test('every text is a { en, fr } object; the catalog description holds 10 to 100 characters', () => {
  const texts = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return undefined;
    for (const [key, value] of Object.entries(node)) {
      if (['label', 'description', 'placeholder'].includes(key)) texts.push([key, value]);
      else walk(value);
    }
    return undefined;
  };
  walk(manifest);
  assert.ok(texts.length > 10);
  for (const [key, value] of texts) {
    assert.equal(typeof value, 'object', key);
    assert.ok(value.en?.trim() && value.fr?.trim(), JSON.stringify(value));
  }
  for (const text of Object.values(manifest.description)) {
    assert.ok(text.length >= 10 && text.length <= 100, text);
  }
});

test('the documentation links of the manifest point at this repository', () => {
  const links = manifest.config_schema.flatMap((f) => f.links ?? []).map((l) => l.url);
  for (const lang of ['en', 'fr']) {
    assert.ok(
      links.includes(
        `https://github.com/LM1LC3N7/gladys-dutch-water-levels/blob/main/docs/${lang}.md`,
      ),
    );
  }
  assert.equal(
    manifest.cover_image,
    'https://raw.githubusercontent.com/LM1LC3N7/gladys-dutch-water-levels/main/cover.png',
  );
});

test('no brand of the State where the integration names itself: store name, devices, features', () => {
  const brand = /rijkswaterstaat|\brws\b|waterinfo/i;
  assert.doesNotMatch(manifest.name, brand);
  for (const text of Object.values(manifest.description)) assert.doesNotMatch(text, brand);
  for (const action of manifest.actions) {
    for (const text of Object.values(action.label)) assert.doesNotMatch(text, brand);
  }
  const device = deviceOf(createFakeGladys(), 'a', 'Place', new Set(FEATURE_DEFS.keys()));
  assert.doesNotMatch(device.name, brand);
  for (const f of device.features) assert.doesNotMatch(f.name, brand);
});

test('the user documentation exists in both languages, says it was never tested for real, credits the source', async () => {
  for (const lang of ['en', 'fr']) {
    const doc = await read(`../docs/${lang}.md`);
    assert.ok(doc.length > 3000, lang);
    assert.match(doc, lang === 'fr' ? /jamais testé/i : /never tested/i);
    assert.match(doc, /Rijkswaterstaat/);
    assert.match(doc, /Public Domain Mark/);
  }
  for (const file of ['../README.md', '../THIRD_PARTY_NOTICES.md']) {
    const text = await read(file);
    assert.match(text, /Rijkswaterstaat/);
    assert.match(text, /not affiliated/i);
  }
});
