import { decodeCsv } from './csv';
import { errorMessage, type Engine } from './engine';
import type { InitRequest, InitResult, RequestEnvelope, ResponseEnvelope, ResultByType, WorkerRequest } from './protocol';

export interface OpenedEngine {
  engine: Engine;
  info: Omit<InitResult, 'schema'>;
}

/** Traduz mensagens em chamadas ao Engine. Toda falha vira resposta: nada escapa e derruba o Worker. */
export function createDispatcher(open: (request: InitRequest) => Promise<OpenedEngine>) {
  let engine: Engine | null = null;

  async function handle(request: WorkerRequest): Promise<ResultByType[WorkerRequest['type']]> {
    if (request.type === 'init') {
      const opened = await open(request);
      engine = opened.engine;
      return { ...opened.info, schema: engine.schema() };
    }
    if (!engine) throw new Error('O banco ainda não foi inicializado.');
    switch (request.type) {
      case 'run':
        return engine.run(request.sql);
      case 'reset':
        return { schema: engine.reset() };
      case 'import-csv':
        return engine.importCsv(request.file.name, decodeCsv(await request.file.arrayBuffer()));
    }
  }

  return async ({ id, request }: RequestEnvelope): Promise<ResponseEnvelope> => {
    try {
      return { id, ok: true, result: await handle(request) };
    } catch (cause) {
      return { id, ok: false, error: errorMessage(cause) };
    }
  };
}
