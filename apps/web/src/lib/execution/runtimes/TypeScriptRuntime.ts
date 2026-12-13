import { RuntimeCallbacks } from '../types';
import { JavaScriptRuntime } from './JavaScriptRuntime';

type Compiler = typeof import('typescript');
let compilerLoad: Promise<Compiler> | undefined;

export class TypeScriptRuntime {
  private jsRuntime = new JavaScriptRuntime();
  private cancelCompilation?: () => void;

  async execute(code: string, callbacks: RuntimeCallbacks): Promise<void> {
    this.terminate();
    let cancel!: () => void;
    const cancelled = new Promise<void>(resolve => { cancel = resolve; });
    this.cancelCompilation = cancel;
    callbacks.onStdout('\x1b[36m[Transpiling TypeScript...]\x1b[0m\r\n');

    try {
      const ts = await Promise.race([this.loadTypeScript(), cancelled]);
      if (!ts || this.cancelCompilation !== cancel) return callbacks.onExit(130);
      const transpiled = ts.transpileModule(code, {
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.ESNext,
          strict: false,
          esModuleInterop: true,
          skipLibCheck: true,
        },
      }).outputText;

      if (this.cancelCompilation !== cancel) return callbacks.onExit(130);
      callbacks.onStdout('\x1b[36m[Running...]\x1b[0m\r\n');
      if (this.cancelCompilation !== cancel) return callbacks.onExit(130);
      this.cancelCompilation = undefined;
      return this.jsRuntime.execute(transpiled, callbacks);
    } catch (err) {
      if (this.cancelCompilation !== cancel) return callbacks.onExit(130);
      this.cancelCompilation = undefined;
      callbacks.onStderr(`TypeScript compilation error:\r\n${err instanceof Error ? err.message : err}\r\n`);
      callbacks.onExit(1);
    }
  }

  sendInput(text: string) { this.jsRuntime.sendInput(text); }
  terminate() {
    this.cancelCompilation?.();
    this.cancelCompilation = undefined;
    this.jsRuntime.terminate();
  }

  private async loadTypeScript(): Promise<Compiler> {
    const host = window as Window & { ts?: Compiler };
    if (host.ts) return host.ts;

    if (!compilerLoad) {
      compilerLoad = new Promise<Compiler>((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://cdn.jsdelivr.net/npm/typescript@5.5/lib/typescript.min.js';
        const failed = () => {
          script.remove();
          reject(new Error('Failed to load TypeScript compiler'));
        };
        script.onload = () => host.ts ? resolve(host.ts) : failed();
        script.onerror = failed;
        document.head.appendChild(script);
      }).finally(() => {
        compilerLoad = undefined;
      });
    }

    return compilerLoad;
  }
}
