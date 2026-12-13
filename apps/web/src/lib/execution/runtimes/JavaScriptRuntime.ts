import { RuntimeCallbacks } from '../types';

export class JavaScriptRuntime {
  private active?: { worker: Worker; cancel: () => void };

  async execute(code: string, callbacks: RuntimeCallbacks): Promise<void> {
    this.terminate();
    const blob = new Blob([this.buildWorkerScript(code)], { type: 'text/javascript' });
    const url = URL.createObjectURL(blob);
    let worker: Worker;
    try {
      worker = new Worker(url);
    } catch (error) {
      URL.revokeObjectURL(url);
      callbacks.onStderr(error instanceof Error ? error.message : 'Could not start worker');
      callbacks.onExit(1);
      return;
    }

    return new Promise<void>((resolve) => {
      const finish = (exitCode: number, error?: string) => {
        if (this.active?.worker !== worker) return;
        this.active = undefined;
        clearTimeout(timeout);
        worker.onmessage = worker.onerror = worker.onmessageerror = null;
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve();
        if (error) callbacks.onStderr(error);
        callbacks.onExit(exitCode);
      };
      const timeout = setTimeout(() => finish(1, '\n[Execution timed out after 15 seconds]\n'), 15_000);
      this.active = { worker, cancel: () => finish(130) };

      worker.onmessage = (e) => {
        if (this.active?.worker !== worker) return;
        const { type, data } = e.data;
        switch (type) {
          case 'stdout': callbacks.onStdout(data); break;
          case 'stderr': callbacks.onStderr(data); break;
          case 'request-input': callbacks.onRequestInput?.(); break;
          case 'exit': finish(data ?? 0); break;
        }
      };

      worker.onerror = (err) => finish(1, err.message || 'Unknown worker error');
      worker.onmessageerror = () => finish(1, 'Could not read worker message');
    });
  }

  sendInput(text: string) {
    this.active?.worker.postMessage({ type: 'stdin', data: text });
  }

  terminate() {
    this.active?.cancel();
  }

  private buildWorkerScript(userCode: string): string {
    return `
      const _stdout = (msg) => postMessage({ type: 'stdout', data: String(msg) });
      const _stderr = (msg) => postMessage({ type: 'stderr', data: String(msg) });

      const console = {
        log: (...args) => _stdout(args.map(a => typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a)).join(' ') + '\\n'),
        error: (...args) => _stderr(args.map(a => String(a)).join(' ') + '\\n'),
        warn: (...args) => _stdout(args.map(a => String(a)).join(' ') + '\\n'),
        info: (...args) => _stdout(args.map(a => String(a)).join(' ') + '\\n'),
        dir: (...args) => _stdout(args.map(a => JSON.stringify(a, null, 2)).join(' ') + '\\n'),
        table: (data) => _stdout(JSON.stringify(data, null, 2) + '\\n'),
      };

      const _inputQueue = [];
      let _inputWaiting = null;

      self.addEventListener('message', (e) => {
        if (e.data.type === 'stdin') {
          if (_inputWaiting) {
            _inputWaiting(e.data.data);
            _inputWaiting = null;
          } else {
            _inputQueue.push(e.data.data);
          }
        }
      });

      const prompt = (msg) => {
        if (msg) _stdout(msg);
        postMessage({ type: 'request-input' });
        return new Promise((resolve) => {
          if (_inputQueue.length > 0) {
            resolve(_inputQueue.shift());
          } else {
            _inputWaiting = resolve;
          }
        });
      };

      const readline = prompt;

      (async () => {
        try {
          await (async function() {
            ${userCode}
          })();
          postMessage({ type: 'exit', data: 0 });
        } catch (err) {
          _stderr((err.stack || err.message || String(err)) + '\\n');
          postMessage({ type: 'exit', data: 1 });
        }
      })();
    `;
  }
}
