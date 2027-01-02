import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build, resolveConfig, type BuildOptions, type Plugin } from 'vite';
import { pruneOldAssets } from './vite.assets';

let root: string;
const file = (name: string) => path.join(root, name);
let old: string;

beforeEach(async () => {
  root = mkdtempSync(path.join(realpathSync(tmpdir()), 'bside-assets-'));
  for (const page of ['index.html', 'mini.html']) {
    writeFileSync(file(page), '<script type="module" src="./app.js"></script>');
  }
  writeFileSync(file('app.js'), 'console.log("app")');
  await compile();
  const generated = readdirSync(file('dist/assets')).find((name) => name.endsWith('.js'));
  expect(generated).toBeDefined();
  old = 'dist/assets/' + generated;
  writeFileSync(file('app.js'), 'console.log("next version")');
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

function compile(options: BuildOptions = {}, plugins: Plugin[] = []) {
  return build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [pruneOldAssets(root), ...plugins],
    build: {
      emptyOutDir: false,
      rollupOptions: { input: [file('index.html'), file('mini.html')] },
      ...options,
    },
  });
}

it('prunes only obsolete hashed assets after writing both pages', async () => {
  mkdirSync(file('dist/p/assets'), { recursive: true });
  const kept = [
    'dist/.gitkeep', 'dist/assets/manual.js', 'dist/assets/office-calendar.js',
    'dist/p/assets/guest-Abcd1234.js',
  ];
  for (const name of kept) writeFileSync(file(name), 'keep');
  mkdirSync(file('public/assets'), { recursive: true });
  writeFileSync(file('public/assets/company-branding.css'), 'body { color: red }');
  await compile();
  expect(existsSync(file(old))).toBe(false);
  for (const name of kept) expect(existsSync(file(name))).toBe(true);
  expect(existsSync(file('dist/assets/company-branding.css'))).toBe(true);
  expect(readdirSync(file('dist/assets')).some((name) => /-[\w-]{8}\.js$/.test(name))).toBe(true);
});

it('preserves a file that replaced a previous output', async () => {
  writeFileSync(file(old), 'manual replacement');
  await compile();
  expect(existsSync(file(old))).toBe(true);
});

it('preserves a previous output that is now a public asset', async () => {
  mkdirSync(file('public/assets'), { recursive: true });
  copyFileSync(file(old), file('public/assets/' + path.basename(old)));
  await compile();
  expect(existsSync(file(old))).toBe(true);
});

it('keeps the previous files on failure and during non-writing builds', async () => {
  await expect(compile({}, [{
    name: 'fail-after-render',
    generateBundle() { throw new Error('test failure'); },
  }])).rejects.toThrow('test failure');
  expect(existsSync(file(old))).toBe(true);
  await compile({ write: false });
  expect(existsSync(file(old))).toBe(true);
});

it('skips watch mode and custom asset paths', async () => {
  const plugin = pruneOldAssets(root);
  for (const build of [{ watch: {} }, { assetsDir: '.' }, { assetsDir: file('other') }]) {
    const config = await resolveConfig({ root, configFile: false, plugins: [plugin], build }, 'build');
    expect(config.plugins.map((p) => p.name)).not.toContain(plugin.name);
  }
});

it('never prunes a different output directory or follows a linked asset directory', async () => {
  mkdirSync(file('other/assets'), { recursive: true });
  const other = file('other/assets/' + path.basename(old));
  copyFileSync(file(old), other);
  await compile({ outDir: 'other' });
  expect(existsSync(other)).toBe(true);
  expect(existsSync(file(old))).toBe(true);
  renameSync(file('dist/assets'), file('original'));
  symlinkSync(file('other/assets'), file('dist/assets'), 'junction');
  await compile();
  expect(existsSync(other)).toBe(true);
});
