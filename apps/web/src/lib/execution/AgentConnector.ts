import { RuntimeCallbacks } from './types';

/**
 * AgentConnector — Connects to the SyncScript Local Agent running on the user's machine.
 * The agent listens on ws://localhost:9876 by default.
 */
export class AgentConnector {
  private ws: WebSocket | null = null;
  private runtimes: string[] = [];
  private connected = false;
  private needsUpdate = false;
  private onStatusChange?: (connected: boolean, runtimes: string[]) => void;
  private messageHandler?: (e: MessageEvent) => void;
  private executionSequence = 0;
  private activeExecution?: { id: string; callbacks: RuntimeCallbacks; resolve: () => void; stopping: boolean; timer?: ReturnType<typeof setTimeout> };

  /**
   * Attempt to connect to the local agent.
   * Returns true if successful, false if agent is not running.
   */
  async connect(port = 9876): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const socket = new WebSocket(`ws://localhost:${port}`);
        this.ws = socket;
        const timeout = setTimeout(() => {
          socket.close();
          resolve(false);
        }, 2000);

        socket.onopen = () => {
          socket.send(JSON.stringify({ type: 'handshake' }));
        };

        socket.onmessage = (e) => {
          if (socket !== this.ws) return;
          try {
            const msg = JSON.parse(e.data);
            if (msg.type === 'handshake-ack') {
              clearTimeout(timeout);
              this.needsUpdate = msg.executionIds !== true;
              if (this.needsUpdate) {
                socket.close();
                resolve(false);
                return;
              }
              this.runtimes = msg.runtimes || [];
              this.connected = true;
              this.onStatusChange?.(true, this.runtimes);
              resolve(true);
            }
          } catch { /* ignore malformed handshake frames */ }
        };

        socket.onerror = () => {
          clearTimeout(timeout);
          resolve(false);
        };

        socket.onclose = () => {
          clearTimeout(timeout);
          resolve(false);
          if (socket !== this.ws) return;
          this.connected = false;
          this.runtimes = [];
          this.onStatusChange?.(false, []);
          this.finishExecution(undefined, 'Local agent disconnected before confirming process exit');
        };
      } catch {
        resolve(false);
      }
    });
  }

  isConnected(): boolean {
    return this.connected && this.ws?.readyState === WebSocket.OPEN;
  }

  getRuntimes(): string[] {
    return this.runtimes;
  }

  onStatus(cb: (connected: boolean, runtimes: string[]) => void) {
    this.onStatusChange = cb;
  }

  /**
   * Execute code on the local machine via the agent.
   */
  async execute(language: string, code: string, callbacks: RuntimeCallbacks): Promise<void> {
    if (!this.isConnected()) {
      callbacks.onStderr(this.needsUpdate
        ? 'Update and restart the SyncScript local agent to enable execution and Stop.\r\n'
        : 'Local agent not connected\r\n');
      callbacks.onExit(1);
      return;
    }

    return new Promise((resolve) => {
      if (this.activeExecution) {
        callbacks.onStderr('A local execution is already active\r\n');
        callbacks.onExit(1);
        resolve();
        return;
      }
      const execution = {
        id: `${Date.now().toString(36)}-${(++this.executionSequence).toString(36)}`,
        callbacks, resolve, stopping: false,
      };
      this.activeExecution = execution;

      this.messageHandler = (e: MessageEvent) => {
        try {
          const msg = JSON.parse(e.data);
          if (msg.executionId !== execution.id || this.activeExecution !== execution) return;
          switch (msg.type) {
            case 'stdout':
              if (!execution.stopping) callbacks.onStdout(msg.data);
              break;
            case 'stderr':
              if (!execution.stopping) callbacks.onStderr(msg.data);
              break;
            case 'waiting-input':
              if (!execution.stopping) callbacks.onRequestInput?.();
              break;
            case 'exit':
              this.finishExecution(execution.id, undefined, msg.code ?? 0);
              break;
          }
        } catch { /* ignore malformed execution frames */ }
      };

      this.ws!.addEventListener('message', this.messageHandler);
      this.ws!.send(JSON.stringify({ type: 'execute', executionId: execution.id, language, code }));
    });
  }

  sendInput(text: string) {
    if (this.isConnected()) {
      if (this.activeExecution && !this.activeExecution.stopping) {
        this.ws!.send(JSON.stringify({ type: 'stdin', executionId: this.activeExecution.id, data: text }));
      }
    }
  }

  kill() {
    const execution = this.activeExecution;
    if (!execution || execution.stopping) return;
    if (!this.isConnected()) {
      this.finishExecution(execution.id, 'Local agent is disconnected. Process exit is unconfirmed.');
      return;
    }
    execution.stopping = true;
    try {
      this.ws!.send(JSON.stringify({ type: 'kill', executionId: execution.id }));
      execution.timer = setTimeout(() => this.finishExecution(execution.id, 'Local agent did not confirm process exit. It may still be running.'), 5000);
    } catch {
      this.finishExecution(execution.id, 'Could not send Stop to the local agent. Process exit is unconfirmed.');
    }
  }

  disconnect() {
    this.finishExecution(undefined, 'Local agent disconnected before confirming process exit');
    if (this.messageHandler && this.ws) {
      this.ws.removeEventListener('message', this.messageHandler);
    }
    this.ws?.close();
    this.ws = null;
    this.connected = false;
    this.runtimes = [];
  }

  private finishExecution(id?: string, unconfirmed?: string, exitCode = 1) {
    const execution = this.activeExecution;
    if (!execution || (id !== undefined && execution.id !== id)) return;
    this.activeExecution = undefined;
    if (execution.timer) clearTimeout(execution.timer);
    if (this.messageHandler && this.ws) this.ws.removeEventListener('message', this.messageHandler);
    this.messageHandler = undefined;
    if (unconfirmed) execution.callbacks.onStderr(`${unconfirmed}\r\n`);
    execution.callbacks.onExit(unconfirmed ? 1 : exitCode, unconfirmed ? 'unconfirmed' : undefined);
    execution.resolve();
  }
}
