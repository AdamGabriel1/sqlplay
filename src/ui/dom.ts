type Child = Node | string | null | false;

/** Cria um elemento. Texto entra sempre como nó de texto, nunca como HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style' | 'dataset'>> & { data?: Record<string, string>; aria?: Record<string, string> } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const { data, aria, ...rest } = props;
  const element = Object.assign(document.createElement(tag), rest);
  Object.assign(element.dataset, data);
  for (const [name, value] of Object.entries(aria ?? {})) element.setAttribute(`aria-${name}`, value);
  element.append(...children.filter((c) => c !== null && c !== false));
  return element;
}

export function download(filename: string, content: string, type: string): void {
  const url = URL.createObjectURL(new Blob([content], { type }));
  h('a', { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Pergunta antes de uma ação arriscada. Esc e "Voltar" contam como não. */
export function confirmDialog(title: string, body: Child[], confirmLabel: string): Promise<boolean> {
  const dialog = h(
    'dialog',
    {},
    h(
      'form',
      { method: 'dialog' },
      h('h2', {}, title),
      ...body,
      h('div', { className: 'dialog-actions' }, h('button', { value: 'no', autofocus: true }, 'Voltar'), h('button', { value: 'yes', className: 'danger' }, confirmLabel)),
    ),
  );
  document.body.append(dialog);
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'yes');
    });
  });
}

export const formatInteger = (n: number): string => n.toLocaleString('pt-BR');
export const formatMs = (ms: number): string => `${ms.toLocaleString('pt-BR', { maximumFractionDigits: ms < 10 ? 2 : 0 })} ms`;
export const plural = (n: number, one: string, many: string): string => `${formatInteger(n)} ${n === 1 ? one : many}`;
