import {
  existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build, resolveConfig, type BuildOptions, type Plugin } from 'vite';
import { pruneOldAssets } from './vite.assets';

let root: string;
const file = (name: string) => path.join(root, name);
const old = 'dist/assets/index-Abcd1234.js';

beforeEach(() => {
  root = mkdtempSync(path.join(realpathSync(tmpdir()), 'bside-assets-'));
  for (const page of ['index.html', 'mini.html']) {
    writeFileSync(file(page), '<script type="module" src="./app.js"></script>');
  }
  writeFileSync(file('app.js'), 'console.log("app")');
  mkdirSync(file('dist/assets'), { recursive: true });
  writeFileSync(file(old), 'old');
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
  const kept = ['dist/.gitkeep', 'dist/assets/manual.js', 'dist/p/assets/guest-Abcd1234.js'];
  for (const name of kept) writeFileSync(file(name), 'keep');
  await compile();
  expect(existsSync(file(old))).toBe(false);
  for (const name of kept) expect(existsSync(file(name))).toBe(true);
  expect(readdirSync(file('dist/assets')).some((name) => /-[\w-]{8}\.js$/.test(name))).toBe(true);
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
  const other = file('other/assets/index-Abcd1234.js');
  writeFileSync(other, 'keep');
  await compile({ outDir: 'other' });
  expect(existsSync(other)).toBe(true);
  expect(existsSync(file(old))).toBe(true);
  renameSync(file('dist/assets'), file('original'));
  symlinkSync(file('other/assets'), file('dist/assets'), 'junction');
  await compile();
  expect(existsSync(other)).toBe(true);
});
