const KEY = 'sqlplay.history';
export const HISTORY_LIMIT = 50;

export function loadHistory(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter((item) => typeof item === 'string').slice(0, HISTORY_LIMIT) : [];
  } catch {
    return []; // Armazenamento bloqueado ou conteúdo corrompido.
  }
}

/** Mais recente primeiro; repetir uma consulta a traz de volta ao topo. */
export function addToHistory(history: readonly string[], sql: string): string[] {
  const entry = sql.replace(/;$/, '');
  const updated = [entry, ...history.filter((item) => item !== entry)].slice(0, HISTORY_LIMIT);
  try {
    localStorage.setItem(KEY, JSON.stringify(updated));
  } catch {
    // Sem espaço ou bloqueado: o histórico vale só para esta aba.
  }
  return updated;
}
