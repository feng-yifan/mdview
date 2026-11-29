#!/usr/bin/env node
// mdview CLI 入口：调用 src/cli.js 的 main，处理退出码与异常。
import { main } from '../src/cli.js';

main(process.argv.slice(2))
  .then((code) => {
    if (Number.isInteger(code)) process.exitCode = code;
  })
  .catch((err) => {
    console.error(err && err.stack ? err.stack : String(err));
    process.exitCode = 1;
  });
