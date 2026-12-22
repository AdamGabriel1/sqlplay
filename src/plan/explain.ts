import type { PlanKind, PlanNode } from './types';

export const KIND_LABELS: Record<PlanKind, string> = {
  scan: 'Varredura completa',
  'scan-index': 'Varredura por índice',
  search: 'Busca direta',
  covering: 'Índice coberto',
  'temp-btree': 'Estrutura temporária',
  subquery: 'Subconsulta',
  other: 'Etapa de apoio',
};

/** Ordem importa: a primeira expressão que casar vence. */
const OTHER_EXPLANATIONS: ReadonlyArray<[RegExp, string]> = [
  [/VIRTUAL TABLE/, 'Lê uma tabela virtual (json_each, FTS e parecidas). Quem decide como percorrer é o módulo dela.'],
  [/^SCAN CONSTANT ROW/, 'Produz uma linha fixa, sem ler nenhuma tabela.'],
  [/VALUES CLAUSE/, 'Produz as linhas escritas no VALUES, sem ler nenhuma tabela.'],
  [/^RIGHT-JOIN/, 'Passada extra do RIGHT ou FULL JOIN: devolve as linhas da tabela da direita que ficaram sem par.'],
  [/FOR IN-OPERATOR/, 'Resolve o IN consultando diretamente a tabela ou o índice, sem montar uma lista à parte.'],
  [/BLOOM FILTER/, 'Monta um filtro rápido que descarta linhas sem par antes de procurá-las de verdade.'],
  [/^MULTI-INDEX OR/, 'Resolve cada lado do OR com o seu próprio índice e junta os resultados sem repetir linhas.'],
  [/^INDEX \d+/, 'Um dos lados do OR, resolvido separadamente.'],
  [/^COMPOUND QUERY|^MERGE/, 'Combina os resultados de vários SELECTs (UNION, INTERSECT ou EXCEPT).'],
  [/^LEFT-MOST SUBQUERY|^LEFT$/, 'O primeiro SELECT da combinação.'],
  [/^RIGHT$|^UNION|^INTERSECT|^EXCEPT/, 'O SELECT seguinte da combinação.'],
  [/^SETUP/, 'Parte inicial de uma consulta recursiva: gera as primeiras linhas.'],
  [/^RECURSIVE STEP/, 'Parte que se repete, usando as linhas da rodada anterior, até não surgir nenhuma nova.'],
];

/** Explicação curta, em português, de uma etapa do plano. */
export function explainNode(node: PlanNode): string {
  const { table, index, condition, purpose } = node;
  const by = condition ? ` pela condição ${condition}` : '';

  if (node.automaticIndex) {
    return `Nenhum índice servia para ${table}, então o SQLite monta um só para esta execução e o descarta no fim. Um índice permanente evita esse custo${by}.`;
  }
  switch (node.kind) {
    case 'scan':
      return `Lê ${table} do começo ao fim, linha por linha. É normal quando você quer quase tudo; é caro quando só algumas linhas interessam.`;
    case 'scan-index':
      return `Percorre o índice ${index} inteiro, na ordem dele, e busca as outras colunas em ${table}. Costuma servir para evitar uma ordenação.`;
    case 'search':
      return index
        ? `Usa o índice ${index} para ir direto às linhas de ${table}${by}, e depois lê o resto de cada linha na tabela.`
        : `Vai direto às linhas de ${table} pela chave primária${condition ? `, com ${condition}` : ''}. É o acesso mais rápido a uma linha.`;
    case 'covering':
      return node.operation === 'search'
        ? `O índice ${index} tem todas as colunas pedidas, então o SQLite busca nele${by} e nem abre a tabela ${table}.`
        : `Percorre o índice ${index} inteiro no lugar da tabela ${table}. Lê todas as entradas, mas são menores que as linhas.`;
    case 'temp-btree':
      return purpose?.includes('ORDER BY')
        ? 'Guarda as linhas em uma árvore temporária para ordená-las, porque nenhum índice já as entrega nessa ordem.'
        : purpose === 'GROUP BY'
          ? 'Usa uma árvore temporária para juntar as linhas de cada grupo. Um índice nas colunas do GROUP BY dispensa essa etapa.'
          : 'Usa uma árvore temporária para achar valores repetidos.';
    case 'subquery':
      return explainSubquery(node.detail);
    case 'other':
      return OTHER_EXPLANATIONS.find(([pattern]) => pattern.test(node.detail))?.[1] ?? 'Etapa interna do SQLite, sem explicação cadastrada.';
  }
}

function explainSubquery(detail: string): string {
  if (detail.startsWith('CORRELATED')) {
    return 'Subconsulta que depende da linha atual da consulta de fora, então pode rodar de novo a cada linha.';
  }
  if (detail.startsWith('SCALAR')) return 'Subconsulta que devolve um único valor. Roda uma vez e o valor é reaproveitado.';
  if (detail.startsWith('LIST')) return 'Subconsulta que monta a lista de valores de um IN. Roda uma vez.';
  if (detail.startsWith('CO-ROUTINE')) return 'Subconsulta que entrega uma linha de cada vez para a consulta de fora, sem guardar tudo.';
  if (detail.startsWith('MATERIALIZE')) return 'Executa a subconsulta inteira e guarda o resultado em uma tabela temporária.';
  return 'Reaproveita o resultado de uma subconsulta que já rodou.';
}
