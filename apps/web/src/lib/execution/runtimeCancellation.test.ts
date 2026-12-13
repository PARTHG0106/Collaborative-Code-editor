import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentConnector } from './AgentConnector';
import { ExecutionOrchestrator } from './ExecutionOrchestrator';
import { JavaScriptRuntime } from './runtimes/JavaScriptRuntime';
import { TypeScriptRuntime } from './runtimes/TypeScriptRuntime';
import type { RuntimeCallbacks } from './types';

function callbacks(): RuntimeCallbacks {
  return { onStdout: vi.fn(), onStderr: vi.fn(), onExit: vi.fn() };
}

function setupWorkers() {
  const workers: Array<{ onmessage: ((event: MessageEvent) => void) | null; onerror: ((event: ErrorEvent) => void) | null; onmessageerror: (() => void) | null; terminate: ReturnType<typeof vi.fn> }> = [];
  vi.stubGlobal('Worker', class {
    onmessage = null;
    onerror = null;
    onmessageerror = null;
    terminate = vi.fn();
    constructor() { workers.push(this); }
  });
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:fixture'), revokeObjectURL: vi.fn() });
  return workers;
}

class FakeWebSocket {
  static OPEN = 1;
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: MessageEvent) => void;
  onerror?: () => void;
  onclose?: () => void;
  sent: string[] = [];
  private listeners = new Set<(event: MessageEvent) => void>();

  constructor(_url: string) { sockets.push(this); }
  send(message: string) { this.sent.push(message); }
  addEventListener(_type: 'message', listener: (event: MessageEvent) => void) { this.listeners.add(listener); }
  removeEventListener(_type: 'message', listener: (event: MessageEvent) => void) { this.listeners.delete(listener); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
  message(data: object) {
    const event = { data: JSON.stringify(data) } as MessageEvent;
    this.onmessage?.(event);
    this.listeners.forEach(listener => listener(event));
  }
}

const sockets: FakeWebSocket[] = [];

async function connectedAgent() {
  sockets.length = 0;
  vi.stubGlobal('WebSocket', FakeWebSocket);
  const agent = new AgentConnector();
  const connected = agent.connect();
  const socket = sockets[0];
  socket.open();
  socket.message({ type: 'handshake-ack', executionIds: true, runtimes: ['python'] });
  await expect(connected).resolves.toBe(true);
  return { agent, socket };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('runtime cancellation', () => {
  it('declines older agents before sending code and reconnects after an upgrade', async () => {
    sockets.length = 0;
    vi.stubGlobal('WebSocket', FakeWebSocket);
    const agent = new AgentConnector();
    const connecting = agent.connect();
    const old = sockets[0];
    old.open();
    old.message({ type: 'handshake-ack', runtimes: ['python'] });
    await expect(connecting).resolves.toBe(false);
    const cb = callbacks();
    await agent.execute('python', 'print(1)', cb);
    expect(old.sent).toHaveLength(1);
    expect(cb.onStderr).toHaveBeenCalledWith(expect.stringContaining('Update and restart'));
    expect(cb.onExit).toHaveBeenCalledWith(1);
    const retry = agent.connect();
    sockets[1].open();
    sockets[1].message({ type: 'handshake-ack', executionIds: true, runtimes: ['python'] });
    await expect(retry).resolves.toBe(true);
    old.onclose?.();
    expect(agent.isConnected()).toBe(true);
    agent.disconnect();
  });

  it('clears a stopped run timer and cannot let it change the next run', async () => {
    vi.useFakeTimers();
    const workers = setupWorkers();
    const runtime = new JavaScriptRuntime();
    const first = callbacks();
    const firstRun = runtime.execute('first', first);
    await vi.advanceTimersByTimeAsync(900);
    runtime.terminate();
    await firstRun;

    const second = callbacks();
    const secondRun = runtime.execute('second', second);
    expect(first.onExit).toHaveBeenCalledOnce();
    expect(first.onExit).toHaveBeenCalledWith(130);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(14_100);
    expect(first.onStderr).not.toHaveBeenCalled();
    expect(second.onExit).not.toHaveBeenCalled();
    expect(workers[1].terminate).not.toHaveBeenCalled();
    workers[1].onmessage?.({ data: { type: 'exit', data: 0 } } as MessageEvent);
    await secondRun;
    expect(second.onExit).toHaveBeenCalledOnce();
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('terminates and releases the worker exactly once after success or error', async () => {
    const workers = setupWorkers();
    const successfulRuntime = new JavaScriptRuntime();
    const success = callbacks();
    const successfulRun = successfulRuntime.execute('console.log(1)', success);
    workers[0].onmessage?.({ data: { type: 'exit', data: 0 } } as MessageEvent);
    await successfulRun;
    expect(success.onExit).toHaveBeenCalledOnce();
    expect(workers[0].terminate).toHaveBeenCalledOnce();

    const failedRuntime = new JavaScriptRuntime();
    const failure = callbacks();
    const failedRun = failedRuntime.execute('throw new Error()', failure);
    workers[1].onerror?.({ message: 'worker failed' } as ErrorEvent);
    await failedRun;
    expect(failure.onStderr).toHaveBeenCalledWith('worker failed');
    expect(failure.onExit).toHaveBeenCalledOnce();
    expect(workers[1].terminate).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('releases the worker when a run times out', async () => {
    vi.useFakeTimers();
    const workers = setupWorkers();
    const runtime = new JavaScriptRuntime();
    const cb = callbacks();
    const run = runtime.execute('while(true) {}', cb);
    await vi.advanceTimersByTimeAsync(15_000);
    await run;
    expect(cb.onStderr).toHaveBeenCalledWith(expect.stringContaining('timed out'));
    expect(cb.onExit).toHaveBeenCalledWith(1);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
  });

  it('cancels TypeScript while the compiler is loading without starting a worker', async () => {
    vi.useFakeTimers();
    const workers = setupWorkers();
    const runtime = new TypeScriptRuntime();
    let resolveCompiler!: (value: any) => void;
    vi.spyOn(runtime as any, 'loadTypeScript').mockImplementation(() => new Promise(resolve => { resolveCompiler = resolve; }));
    const cb = callbacks();
    const run = runtime.execute('const answer: number = 42;', cb);

    runtime.terminate();
    await run;
    resolveCompiler({ ScriptTarget: { ES2022: 1 }, ModuleKind: { ESNext: 1 }, transpileModule: () => ({ outputText: 'const answer = 42;' }) });
    await vi.advanceTimersByTimeAsync(0);

    expect(workers).toHaveLength(0);
    expect(cb.onStdout).toHaveBeenCalledTimes(1);
    expect(cb.onExit).toHaveBeenCalledOnce();
    expect(cb.onExit).toHaveBeenCalledWith(130);
  });

  it('keeps local Stop pending for a matching exit and ignores late frames from old runs', async () => {
    const { agent, socket } = await connectedAgent();
    const cb = callbacks();
    const first = agent.execute('python', 'print(1)', cb);
    const firstRequest = JSON.parse(socket.sent.at(-1)!);

    agent.kill();
    expect(JSON.parse(socket.sent.at(-1)!)).toEqual({ type: 'kill', executionId: firstRequest.executionId });
    socket.message({ type: 'stdout', executionId: firstRequest.executionId, data: 'late output' });
    expect(cb.onStdout).not.toHaveBeenCalled();
    expect(cb.onExit).not.toHaveBeenCalled();

    socket.message({ type: 'exit', executionId: firstRequest.executionId, code: 130 });
    await first;
    expect(cb.onExit).toHaveBeenCalledOnce();
    expect(cb.onExit).toHaveBeenCalledWith(130, undefined);

    const next = callbacks();
    const second = agent.execute('python', 'print(2)', next);
    const secondRequest = JSON.parse(socket.sent.at(-1)!);
    socket.message({ type: 'exit', executionId: firstRequest.executionId, code: 1 });
    expect(next.onExit).not.toHaveBeenCalled();
    socket.message({ type: 'exit', executionId: secondRequest.executionId, code: 0 });
    await second;
    expect(next.onExit).toHaveBeenCalledWith(0, undefined);
  });

  it('reports a local disconnect as unconfirmed instead of reporting process exit', async () => {
    const { agent } = await connectedAgent();
    const cb = callbacks();
    const run = agent.execute('python', 'while True: pass', cb);
    agent.disconnect();
    await run;
    expect(cb.onStderr).toHaveBeenCalledWith(expect.stringContaining('before confirming process exit'));
    expect(cb.onExit).toHaveBeenCalledWith(1, 'unconfirmed');
  });

  it('keeps an agent run active after Stop until its execution-specific exit arrives', async () => {
    const orchestrator = new ExecutionOrchestrator();
    const stopAgent = vi.fn();
    let activeCallbacks!: RuntimeCallbacks;
    let finish!: () => void;
    const first = callbacks();
    const run = orchestrator.execute(
      'main.py',
      'print(1)',
      first,
      async (_language, _code, cb) => {
        activeCallbacks = cb;
        await new Promise<void>(resolve => { finish = resolve; });
      },
      undefined,
      'local-agent',
      stopAgent,
    );

    orchestrator.cancel();
    expect(stopAgent).toHaveBeenCalledOnce();
    expect(orchestrator.getIsRunning()).toBe(true);
    const rejected = callbacks();
    await orchestrator.execute('main.py', 'print(2)', rejected, undefined, undefined, 'local-agent');
    expect(rejected.onExit).toHaveBeenCalledWith(1);

    activeCallbacks.onExit(130);
    finish();
    await run;
    expect(orchestrator.getIsRunning()).toBe(false);
    activeCallbacks.onStdout('stale');
    expect(first.onStdout).not.toHaveBeenCalledWith('stale');
  });
});
