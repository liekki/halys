// Fails the build if it contains a models/ folder: Vite copies all of public/, and public/models/ held
// Tabletop Simulator models and tile photos, which are for personal use only.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

if (existsSync(fileURLToPath(new URL('../dist/models', import.meta.url)))) {
  console.error('dist/models/ holds mod files that must not be published. Delete public/models/ and build again.');
  process.exit(1);
}
