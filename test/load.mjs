// src/ の GAS のファイルを、Node の vm で1つの環境に読み込む。
// GAS と同じく、トップレベルの const や function はファイルをまたいで共有される。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const SRC = path.resolve(import.meta.dirname, '..', 'src');

/**
 * @param {string[]} files 読み込む src/ のファイル名(順番どおりに読む)
 * @param {object} globals GAS の API の偽物など、環境に置くもの
 */
export function loadGas(files, globals = {}) {
  const context = vm.createContext({ console, ...globals });
  for (const f of files) {
    const code = fs.readFileSync(path.join(SRC, f), 'utf8');
    vm.runInContext(code, context, { filename: f });
  }
  /** トップレベルの const も含めて、式を評価して返す */
  context.$ = (expr) => vm.runInContext(expr, context);
  return context;
}
