import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { loadGas } from './load.mjs';

// GAS 上でしか呼ばれないファイルも含め、すべてのファイルが構文エラーなく読み込めること
test('src のすべての .js と画面のスクリプトを読み込める', () => {
  const src = path.resolve(import.meta.dirname, '..', 'src');
  loadGas(fs.readdirSync(src).filter((f) => f.endsWith('.js')));
  const html = fs.readFileSync(path.join(src, 'web', 'app.html'), 'utf8');
  new Function(html.replace(/^\s*<script>/, '').replace(/<\/script>\s*$/, ''));
});
