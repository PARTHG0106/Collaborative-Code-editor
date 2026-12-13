import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { ProcessExecutor } from '../dist/executor.js';

test('Stop targets the active execution and confirms its child exit', async () => {
  const executor = new ProcessExecutor();
  const output = [];
  const errors = [];
  const exits = [];
  let resolveExit;
  const exited = new Promise(resolve => { resolveExit = resolve; });
  const callbacks = {
    onStdout: data => output.push(data),
    onStderr: data => errors.push(data),
    onExit: code => { exits.push(code); resolveExit(code); },
  };

  const execution = executor.execute('javascript', 'let count = 0; setInterval(() => console.log(++count), 20);', 'run-a', callbacks);
  try {
    const deadline = Date.now() + 3000;
    while (!output.length && Date.now() < deadline) await delay(10);
    assert.ok(output.length > 0, 'the child should begin producing progress before Stop');

    executor.kill('older-run');
    await delay(50);
    assert.deepEqual(exits, [], 'a mismatched Stop must not finish the active run');

    executor.kill('run-a');
    assert.equal(await Promise.race([exited, delay(3000).then(() => 'timeout')]), 130);
    await execution;
    assert.deepEqual(exits, [130]);
    assert.deepEqual(errors, []);
  } finally {
    executor.kill('run-a');
    await execution;
  }
});
