import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const plan = (page: Page) => page.locator('.plan');

async function write(page: Page, sql: string): Promise<void> {
  await page.locator('.cm-content').fill(sql);
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(plan(page).getByText('SCAN pedidos').first()).toBeVisible();
});

test('abre com o exemplo carregado e isolamento de origem ativo', async ({ page }) => {
  await expect(page.locator('.schema summary')).toHaveText(['clientes500', /^itens_pedido/, 'pedidos5.000', 'produtos200']);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await expect(page.locator('.storage')).toContainText('salvo neste navegador');
});

test('criar o índice muda o plano de SCAN para SEARCH', async ({ page }) => {
  const query = 'SELECT * FROM pedidos WHERE cliente_id = 10';
  await write(page, 'CREATE INDEX idx_teste ON pedidos(cliente_id)');
  await page.keyboard.press('ControlOrMeta+Enter');
  const search = 'SEARCH pedidos USING INDEX idx_teste (cliente_id=?)';
  await expect(page.locator('.comparison')).toContainText('O plano da última consulta mudou');
  await expect(page.locator('.comparison')).toContainText(search);
  await write(page, query);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(plan(page).getByRole('button', { name: search }).last()).toBeVisible();
  await expect(page.locator('.comparison')).toContainText('O plano mudou desde a última execução');
});

test('a interface responde e cancela durante uma consulta sem fim', async ({ page }) => {
  await write(page, 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n');
  await page.getByRole('button', { name: 'Executar', exact: true }).click();
  await expect(page.getByText('Executando…')).toBeVisible();
  await page.locator('.schema summary').first().click();
  await expect(page.locator('.schema details').first()).toHaveAttribute('open');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('alert')).toContainText('interrupted');
});

test('erro de sintaxe mostra a posição e o Worker continua vivo', async ({ page }) => {
  await write(page, 'SELECT 1;\nSELECT * FRM pedidos');
  await page.getByRole('button', { name: 'Executar tudo' }).click();
  await expect(page.getByRole('button', { name: 'Ir para linha 2, coluna 10' })).toBeVisible();
  await write(page, 'SELECT 41 + 1');
  await page.getByRole('button', { name: 'Executar', exact: true }).click();
  await expect(page.getByRole('cell', { name: '42' })).toBeVisible();
});

test('avisa antes de DROP; os dados persistem e o exemplo pode ser restaurado', async ({ page }) => {
  await write(page, 'DROP TABLE produtos');
  await page.getByRole('button', { name: 'Executar', exact: true }).click();
  await page.getByRole('button', { name: 'Voltar' }).click();
  await expect(page.locator('.schema summary')).toHaveCount(4);
  await page.getByRole('button', { name: 'Executar', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Executar' }).click();
  await expect(page.locator('.schema summary')).toHaveCount(3);
  await page.reload();
  await expect(page.locator('.schema summary')).toHaveCount(3);
  await page.getByRole('button', { name: 'Restaurar exemplo' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Restaurar exemplo' }).click();
  await expect(page.locator('.schema summary')).toHaveCount(4);
});

test('importa CSV e exporta o resultado', async ({ page }) => {
  await page.locator('input[type=file]').setInputFiles({ name: 'cidades.csv', mimeType: 'text/csv', buffer: Buffer.from('nome;uf\nMaués;AM\nBelém;PA') });
  await expect(page.getByText('Tabela cidades criada com 2 linhas.')).toBeVisible();
  await write(page, 'SELECT * FROM cidades');
  await page.getByRole('button', { name: 'Executar', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Maués' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar CSV' }).click();
  expect((await download).suggestedFilename()).toBe('resultado.csv');
});

test('exporta o plano em JSON', async ({ page }) => {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar JSON' }).click();
  const data: unknown = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  expect(data).toMatchObject({ format: 'sqlplay.plan', schemaVersion: 1, tables: [{ name: 'pedidos', rowCount: 5000 }] });
});

test('não faz nenhuma chamada de rede ao executar consultas', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await write(page, 'SELECT count(*) FROM itens_pedido');
  await page.getByRole('button', { name: 'Executar', exact: true }).click();
  await expect(plan(page).getByText(/SCAN itens_pedido/).first()).toBeVisible();
  expect(requests).toEqual([]);
});
