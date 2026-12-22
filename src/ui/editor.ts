import { closeCompletion } from '@codemirror/autocomplete';
import { sql, SQLite } from '@codemirror/lang-sql';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, Prec } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { basicSetup, EditorView } from 'codemirror';
import { splitStatements, statementAt } from '../sql/statements';
import type { TableInfo } from '../worker/protocol';

const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--subquery)', fontWeight: '600' },
  { tag: [tags.string, tags.special(tags.string)], color: 'var(--search)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--covering)' },
  { tag: tags.comment, color: 'var(--ink-soft)', fontStyle: 'italic' },
  { tag: tags.typeName, color: 'var(--covering)' },
]);

/** Trecho a executar e onde ele começa no editor. */
export interface Fragment {
  sql: string;
  start: number;
}

export class SqlEditor {
  private readonly language = new Compartment();
  private readonly view: EditorView;

  constructor(parent: HTMLElement, doc: string, onRun: (scope: 'current' | 'all') => void) {
    const run = (scope: 'current' | 'all') => () => {
      closeCompletion(this.view);
      onRun(scope);
      return true;
    };
    this.view = new EditorView({
      parent,
      doc,
      extensions: [
        // Precisa vir antes do keymap padrão, que usa Mod-Enter para inserir linha.
        Prec.highest(
          keymap.of([
            { key: 'Mod-Enter', run: run('current') },
            { key: 'Mod-Shift-Enter', run: run('all') },
          ]),
        ),
        basicSetup,
        this.language.of(sql({ dialect: SQLite })),
        syntaxHighlighting(highlight),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': 'Editor de SQL' }),
      ],
    });
  }

  get text(): string {
    return this.view.state.doc.toString();
  }

  /** Seleção; sem seleção, a instrução sob o cursor; sem nenhuma, o script todo. */
  fragment(scope: 'current' | 'all'): Fragment {
    const all = { sql: this.text, start: 0 };
    if (scope === 'all') return all;
    const { from, to, head } = this.view.state.selection.main;
    if (from !== to) return { sql: this.view.state.sliceDoc(from, to), start: from };
    const statement = statementAt(this.text, head);
    return statement ? { sql: statement.text, start: statement.start } : all;
  }

  goTo(offset: number): void {
    const anchor = Math.min(offset, this.view.state.doc.length);
    this.view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
    this.view.focus();
  }

  /** Acrescenta a consulta no fim e a seleciona, sem apagar o que já está escrito. */
  append(statement: string): void {
    const existing = splitStatements(this.text).find((s) => s.text.replace(/;$/, '') === statement);
    if (existing) return this.goTo(existing.start);
    const { length } = this.view.state.doc;
    const lastStatement = splitStatements(this.text).at(-1)?.text;
    const glue = length === 0 ? '' : lastStatement && !lastStatement.endsWith(';') ? '\n;\n\n' : '\n\n';
    const from = length + glue.length;
    this.view.dispatch({
      changes: { from: length, insert: glue + statement },
      selection: { anchor: from, head: from + statement.length },
      scrollIntoView: true,
    });
    this.view.focus();
  }

  /** Alimenta o autocompletar com as tabelas e colunas reais. */
  setSchema(tables: readonly TableInfo[]): void {
    const schema = Object.fromEntries(tables.map((t) => [t.name, t.columns.map((c) => c.name)]));
    this.view.dispatch({ effects: this.language.reconfigure(sql({ dialect: SQLite, schema })) });
  }
}
