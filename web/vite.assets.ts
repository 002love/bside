import { lstatSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// Vite appends an eight-character hash to the scripts, styles and fonts in this build.
const GENERATED = /-[\w-]{8}\.(?:js|css|woff2)$/;

/** Leave dist/.gitkeep, the guest page and the last working build alone until both pages are written. */
export function pruneOldAssets(webRoot: string): Plugin {
  const dist = path.resolve(webRoot, 'dist');
  const assets = path.join(dist, 'assets');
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
    writeBundle({ dir }, files) {
      if (!dir || path.resolve(dir) !== dist || !files['index.html'] || !files['mini.html']) return;
      // Neither a CLI override nor a symlink can direct cleanup to another folder.
      if (!lstatSync(dist, { throwIfNoEntry: false })?.isDirectory()) return;
      if (!lstatSync(assets, { throwIfNoEntry: false })?.isDirectory()) return;

      for (const entry of readdirSync(assets, { withFileTypes: true })) {
        if (entry.isFile() && GENERATED.test(entry.name) && !files[`assets/${entry.name}`]) {
          unlinkSync(path.join(assets, entry.name));
        }
      }
    },
  };
}
