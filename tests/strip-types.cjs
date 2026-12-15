const { stripTypeScriptTypes } = require('node:module');

module.exports = {
  /** Node.js本番実行時と同じ方法で型注釈を取り除く。 */
  process(source) {
    return { code: stripTypeScriptTypes(source) };
  }
};
