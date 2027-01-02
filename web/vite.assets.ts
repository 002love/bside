import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

function digest(file: string) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Leave dist/.gitkeep, the guest page and the last working build alone until both pages are written. */
export function pruneOldAssets(webRoot: string): Plugin {
  const dist = path.resolve(webRoot, 'dist');
  const assets = path.join(dist, 'assets');
  // Keep the inventory outside dist so it never ships in the desktop app.
  const inventory = path.join(webRoot, '.bside-assets');
  let publicDir: string;
  return {
    name: 'bside:prune-old-assets',
    apply({ build }, { command }) {
      return (
        command === 'build' &&
        !build?.watch &&
        build?.write !== false &&
        (build?.assetsDir ?? 'assets') === 'assets'
      );
    },
    configResolved(config) {
      publicDir = config.publicDir;
    },
    writeBundle({ dir }, files) {
      if (!dir || path.resolve(dir) !== dist || !files['index.html'] || !files['mini.html']) return;
      // Neither a CLI override nor a symlink can direct cleanup to another folder.
      if (!lstatSync(dist, { throwIfNoEntry: false })?.isDirectory()) return;
      if (!lstatSync(assets, { throwIfNoEntry: false })?.isDirectory()) return;

      const saved = lstatSync(inventory, { throwIfNoEntry: false });
      if (saved && !saved.isFile()) return;
      const previous = new Map<string, string>();
      if (saved) {
        for (const line of readFileSync(inventory, 'utf8').split('\n')) {
          const [hash, name] = line.split(' ');
          if (name) previous.set(name, hash);
        }
      }
      const current: string[] = [];
      for (const entry of readdirSync(assets, { withFileTypes: true })) {
        if (!entry.isFile() || !/^[\w.-]+$/.test(entry.name)) continue;
        const key = `assets/${entry.name}`;
        // Vite also copies public files here, without including them in the bundle.
        if (publicDir && existsSync(path.join(publicDir, key))) continue;
        const file = path.join(assets, entry.name);
        if (Object.hasOwn(files, key)) {
          current.push(`${digest(file)} ${entry.name}`);
        } else if (previous.has(entry.name) && previous.get(entry.name) === digest(file)) {
          unlinkSync(file);
        }
      }
      writeFileSync(inventory, current.join('\n'));
    },
  };
}
