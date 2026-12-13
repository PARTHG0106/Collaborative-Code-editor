import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';

export interface ExecCallbacks {
  onStdout: (data: string) => void;
  onStderr: (data: string) => void;
  onExit: (code: number) => void;
}

interface LangConfig {
  extension: string;
  run: (file: string) => string[];
  compile?: (file: string) => string[];
}

/**
 * A minimal environment for a user-submitted program.
 *
 * The agent executes code on the developer's own machine. Previously it spawned
 * with `{ ...process.env }`, so submitted code could read every variable in the
 * developer's shell - cloud tokens, API keys, CI secrets. We pass only an
 * allowlist of OS-essential variables (plus PATH so toolchains resolve) so a
 * program cannot harvest the operator's secrets. This is defense-in-depth
 * alongside binding the agent to loopback and checking the connection Origin.
 */
function buildAgentEnv(cwd: string): Record<string, string> {
  // Variables many runtimes/compilers genuinely need to function, especially on
  // Windows. Deliberately excludes anything that commonly holds credentials.
  const PASSTHROUGH = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SystemDrive',
    'WINDIR',
    'ComSpec',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'TZ',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
  ];

  const env: Record<string, string> = {
    HOME: cwd,
    PWD: cwd,
    PYTHONUNBUFFERED: '1',
  };

  for (const key of PASSTHROUGH) {
    const value = process.env[key];
    if (typeof value === 'string') env[key] = value;
  }

  return env;
}

const LANG_CONFIG: Record<string, LangConfig> = {
  javascript:  { extension: '.js',   run: (f) => ['node', f] },
  typescript:  { extension: '.ts',   run: (f) => ['npx', 'tsx', f] },
  python:      { extension: '.py',   run: (f) => [os.platform() === 'win32' ? 'python' : 'python3', f] },
  c:           { extension: '.c',
    compile: (f) => ['gcc', f, '-o', f.replace('.c', os.platform() === 'win32' ? '.exe' : '')],
    run: (f) => [f.replace('.c', os.platform() === 'win32' ? '.exe' : '')] },
  cpp:         { extension: '.cpp',
    compile: (f) => ['g++', f, '-o', f.replace('.cpp', os.platform() === 'win32' ? '.exe' : '')],
    run: (f) => [f.replace('.cpp', os.platform() === 'win32' ? '.exe' : '')] },
  java:        { extension: '.java',
    compile: (f) => ['javac', f],
    run: (f) => ['java', '-cp', path.dirname(f), path.basename(f, '.java')] },
  go:          { extension: '.go',   run: (f) => ['go', 'run', f] },
  rust:        { extension: '.rs',
    compile: (f) => ['rustc', f, '-o', f.replace('.rs', os.platform() === 'win32' ? '.exe' : '')],
    run: (f) => [f.replace('.rs', os.platform() === 'win32' ? '.exe' : '')] },
  php:         { extension: '.php',  run: (f) => ['php', f] },
  ruby:        { extension: '.rb',   run: (f) => ['ruby', f] },
  csharp:      { extension: '.cs',   run: (f) => ['dotnet', 'script', f] },
  kotlin:      { extension: '.kt',
    compile: (f) => ['kotlinc', f, '-include-runtime', '-d', f.replace('.kt', '.jar')],
    run: (f) => ['java', '-jar', f.replace('.kt', '.jar')] },
};

export class ProcessExecutor {
  private activeProcess: ChildProcess | null = null;
  private timeout: NodeJS.Timeout | null = null;
  private tmpDir: string | null = null;
  private activeExecutionId: string | null = null;
  private cancelledExecutionId: string | null = null;
  private timedOutExecutionId: string | null = null;

  async execute(language: string, code: string, executionId: string, callbacks: ExecCallbacks): Promise<void> {
    if (this.activeExecutionId) {
      callbacks.onStderr('Another local execution is still active\n');
      callbacks.onExit(1);
      return;
    }
    const config = LANG_CONFIG[language];
    if (!config) {
      callbacks.onStderr(`Unsupported language: ${language}\n`);
      callbacks.onExit(1);
      return;
    }

    this.activeExecutionId = executionId;
    this.cancelledExecutionId = null;
    this.timedOutExecutionId = null;
    const dirId = crypto.randomBytes(6).toString('hex');
    this.tmpDir = path.join(os.tmpdir(), `syncscript-${dirId}`);

    try {
      fs.mkdirSync(this.tmpDir, { recursive: true });
      let filename = `main${config.extension}`;
      if (language === 'java') {
        const classMatch = code.match(/public\s+class\s+(\w+)/);
        if (classMatch) filename = `${classMatch[1]}.java`;
      }
      const tmpFile = path.join(this.tmpDir, filename);
      fs.writeFileSync(tmpFile, code, 'utf-8');
      this.timeout = setTimeout(() => {
        if (this.activeExecutionId !== executionId) return;
        this.timedOutExecutionId = executionId;
        callbacks.onStderr('\n[Execution timed out after 15 seconds]\n');
        this.kill(executionId);
      }, 15_000);

      // Compile if needed
      if (config.compile) {
        const [cmd, ...args] = config.compile(tmpFile);
        const exitCode = await this.spawnAndWait(cmd, args, this.tmpDir, callbacks, false, executionId);
        if (this.cancelledExecutionId === executionId) {
          callbacks.onExit(this.timedOutExecutionId === executionId ? 1 : 130);
          return;
        }
        if (exitCode !== 0) {
          callbacks.onExit(exitCode);
          return;
        }
      }
      if (this.cancelledExecutionId === executionId || this.activeExecutionId !== executionId) {
        callbacks.onExit(this.timedOutExecutionId === executionId ? 1 : 130);
        return;
      }

      // Run
      const [cmd, ...args] = config.run(tmpFile);
      this.activeProcess = spawn(cmd, args, {
        cwd: this.tmpDir,
        // A minimal env: user code runs with the developer's own privileges on
        // their machine, so there is no reason to also expose every secret in
        // their shell environment (cloud tokens, API keys) to submitted code.
        env: buildAgentEnv(this.tmpDir),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      this.activeProcess.stdout?.on('data', (d: Buffer) => { if (!this.cancelledExecutionId) callbacks.onStdout(d.toString()); });
      this.activeProcess.stderr?.on('data', (d: Buffer) => { if (!this.cancelledExecutionId) callbacks.onStderr(d.toString()); });

      const exitCode = await new Promise<number>((resolve) => {
        this.activeProcess!.once('error', () => resolve(1));
        this.activeProcess!.once('close', (code) => {
          resolve(code ?? 1);
        });
      });
      callbacks.onExit(this.cancelledExecutionId === executionId
        ? (this.timedOutExecutionId === executionId ? 1 : 130)
        : exitCode);
    } catch (error) {
      if (this.cancelledExecutionId === executionId) {
        callbacks.onExit(this.timedOutExecutionId === executionId ? 1 : 130);
      } else {
        callbacks.onStderr(`${error instanceof Error ? error.message : String(error)}\n`);
        callbacks.onExit(1);
      }
    } finally {
      this.cleanup(executionId);
    }
  }

  sendInput(executionId: string, data: string) {
    if (this.activeExecutionId === executionId && this.activeProcess?.stdin?.writable && !this.cancelledExecutionId) {
      this.activeProcess.stdin.write(data + '\n');
    }
  }

  kill(executionId?: string) {
    const currentId = this.activeExecutionId;
    if (!currentId || (executionId !== undefined && executionId !== currentId)) return;
    this.cancelledExecutionId = currentId;
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
    try { this.activeProcess?.kill('SIGKILL'); } catch { /* Wait for the caller's unconfirmed-stop timeout. */ }
  }

  private cleanup(executionId: string) {
    if (this.activeExecutionId !== executionId) return;
    this.activeProcess = null;
    if (this.timeout) clearTimeout(this.timeout);
    if (this.tmpDir) {
      try { fs.rmSync(this.tmpDir, { recursive: true, force: true }); } catch {}
      this.tmpDir = null;
    }
    this.activeExecutionId = null;
    this.cancelledExecutionId = null;
    this.timedOutExecutionId = null;
  }

  private spawnAndWait(
    cmd: string, args: string[], cwd: string,
    callbacks: ExecCallbacks, captureStdout: boolean, executionId: string
  ): Promise<number> {
    return new Promise((resolve) => {
      const proc = spawn(cmd, args, { cwd, env: buildAgentEnv(cwd), stdio: ['pipe', 'pipe', 'pipe'] });
      this.activeProcess = proc;
      if (captureStdout) proc.stdout?.on('data', (d: Buffer) => callbacks.onStdout(d.toString()));
      proc.stderr?.on('data', (d: Buffer) => { if (!this.cancelledExecutionId) callbacks.onStderr(d.toString()); });
      proc.once('error', () => {
        if (this.activeExecutionId === executionId && this.activeProcess === proc) this.activeProcess = null;
        resolve(1);
      });
      proc.once('close', (code) => {
        if (this.activeExecutionId === executionId && this.activeProcess === proc) this.activeProcess = null;
        resolve(code ?? 1);
      });
    });
  }
}
