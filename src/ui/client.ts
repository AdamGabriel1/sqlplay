import type { RequestEnvelope, ResponseEnvelope, ResultByType, WorkerRequest } from '../worker/protocol';

interface Pending {
  resolve: (result: ResultByType[WorkerRequest['type']]) => void;
  reject: (error: Error) => void;
}

/** Lado da UI na conversa com o Worker: uma Promise por requisição. */
export class DatabaseClient {
  private readonly worker = new Worker(new URL('../worker/worker.ts', import.meta.url), { type: 'module' });
  private readonly pending = new Map<number, Pending>();
  private readonly cancelFlag = self.crossOriginIsolated ? new Int32Array(new SharedArrayBuffer(4)) : null;
  private nextId = 1;

  constructor() {
    this.worker.addEventListener('message', ({ data }: MessageEvent<ResponseEnvelope>) => {
      const pending = this.pending.get(data.id);
      this.pending.delete(data.id);
      if (data.ok) pending?.resolve(data.result);
      else pending?.reject(new Error(data.error));
    });
    this.worker.addEventListener('error', (event) => {
      const error = new Error(`O Worker do banco falhou: ${event.message || 'erro ao carregar'}. Recarregue a página.`);
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    });
  }

  get canCancel(): boolean {
    return this.cancelFlag !== null;
  }

  init(): Promise<ResultByType['init']> {
    return this.send({ type: 'init', cancelFlag: this.cancelFlag });
  }

  send<R extends WorkerRequest>(request: R): Promise<ResultByType[R['type']]> {
    const envelope: RequestEnvelope = { id: this.nextId++, request };
    // Zera um cancelamento que tenha chegado depois do fim da consulta anterior.
    if (this.cancelFlag) Atomics.store(this.cancelFlag, 0, 0);
    return new Promise((resolve, reject) => {
      // O id liga cada resposta à sua requisição, então o tipo do resultado é o de R.
      this.pending.set(envelope.id, { resolve: resolve as Pending['resolve'], reject });
      this.worker.postMessage(envelope);
    });
  }

  cancel(): void {
    if (this.cancelFlag) Atomics.store(this.cancelFlag, 0, 1);
  }
}
