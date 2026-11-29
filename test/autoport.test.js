// 多实例启动：默认端口被占用时自动顺延到下一个空闲端口。
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.js';

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('端口被占用时自动顺延到下一个空闲端口', async () => {
  const first = await startServer({ port: 0, host: '127.0.0.1', launchDir: process.cwd() });
  try {
    const requested = first.port;
    const second = await startServer({ port: requested, host: '127.0.0.1', launchDir: process.cwd() });
    try {
      assert.notEqual(second.port, requested, '第二个实例应使用不同端口');
      assert.equal(second.requestedPort, requested);
      assert.equal(second.autoSwitched, true);
      // 第一个实例仍可访问
      const res = await fetch(`http://127.0.0.1:${first.port}/api/info`);
      assert.equal(res.status, 200);
    } finally {
      await close(second.server);
    }
  } finally {
    await close(first.server);
  }
});

test('port=0 使用系统随机端口', async () => {
  const s = await startServer({ port: 0, host: '127.0.0.1', launchDir: process.cwd() });
  try {
    assert.ok(s.port > 0);
    assert.equal(s.requestedPort, 0);
    assert.equal(s.autoSwitched, true); // 0 与随机端口必然不同，但不代表冲突
  } finally {
    await close(s.server);
  }
});

test('autoPort=false 时端口被占用应抛出 EADDRINUSE', async () => {
  const first = await startServer({ port: 0, host: '127.0.0.1', launchDir: process.cwd() });
  try {
    await assert.rejects(
      () => startServer({ port: first.port, host: '127.0.0.1', autoPort: false, launchDir: process.cwd() }),
      (err) => err && err.code === 'EADDRINUSE'
    );
  } finally {
    await close(first.server);
  }
});
