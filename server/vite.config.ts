// Builds dist-server/: the service for link previews, with its art and fonts. Only @napi-rs/canvas stays outside.
import { copyFileSync, cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

const root = join(import.meta.dirname, '..'), out = join(root, 'dist-server');

function files(): Plugin {
  return {
    name: 'share-files',
    closeBundle() {
      cpSync(join(root, 'server/art'), join(out, 'art'), { recursive: true });
      copyFileSync(join(root, 'public/icons/icon.svg'), join(out, 'icon.svg'));
      mkdirSync(join(out, 'fonts'), { recursive: true });
      for (const f of ['oxanium-latin-600-normal', 'oxanium-latin-700-normal', 'rajdhani-latin-700-normal', 'saira-extra-condensed-latin-700-normal'])
        copyFileSync(join(root, 'node_modules/@fontsource', f.replace(/-latin.*/, ''), 'files', `${f}.woff2`), join(out, 'fonts', `${f}.woff2`));
      writeFileSync(join(out, 'package.json'), '{ "type": "module" }\n');
    },
  };
}

export default defineConfig({
  root,
  publicDir: false,
  plugins: [files()],
  build: { ssr: true, target: 'node24', outDir: out, emptyOutDir: true, rollupOptions: { input: [join(root, 'server/main.ts'), join(root, 'server/draw.ts')] } },
});
