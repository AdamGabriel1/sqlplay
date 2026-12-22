import type { TableInfo } from '../worker/protocol';
import { formatInteger, h } from './dom';

function renderTable(table: TableInfo, open: boolean): HTMLElement {
  const count = table.kind === 'view' ? 'view' : table.rowCount === null ? '' : formatInteger(table.rowCount);
  return h(
    'details',
    { open, data: { table: table.name } },
    h('summary', {}, h('b', {}, table.name), h('span', {}, count)),
    h(
      'ul',
      { className: 'columns' },
      ...table.columns.map((c) => h('li', {}, h('code', {}, c.name), h('span', {}, c.type.toLowerCase(), c.primaryKey && ' (chave)'))),
    ),
    table.indexes.length > 0 &&
      h('div', { className: 'indexes' }, h('h3', {}, 'Índices'), h('ul', {}, ...table.indexes.map((i) => h('li', {}, h('code', {}, i.name), h('span', {}, `${i.unique ? 'único em ' : 'em '}${i.columns.join(', ')}`))))),
  );
}

export function renderSchema(container: HTMLElement, tables: readonly TableInfo[]): void {
  // Na primeira vez tudo começa fechado; depois, mantém abertas as que o usuário abriu.
  const open = new Set(Array.from(container.querySelectorAll<HTMLElement>('details[open]'), (d) => d.dataset['table']));
  container.replaceChildren(
    ...(tables.length ? tables.map((t) => renderTable(t, open.has(t.name))) : [h('p', { className: 'empty' }, 'Nenhuma tabela. Crie uma com CREATE TABLE, importe um CSV ou restaure o exemplo.')]),
  );
}
