const assert = require('assert');
const http = require('http');
const {
  app,
  TRIBUNAIS,
  extrairApenasDigitos,
  formatarNumeroCNJ,
  identificarTribunalPorCNJ,
  normalizarProcesso,
  detectarBaixa,
} = require('./server');

function requestJson(baseUrl, method, path, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      url,
      {
        method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => {
          const isJson = (res.headers['content-type'] || '').includes('json');
          resolve({ status: res.statusCode, data: isJson ? JSON.parse(raw) : raw });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function run() {
  // 1. Lista oficial completa (91 tribunais, todos em minúsculas, sem duplicatas)
  assert.strictEqual(TRIBUNAIS.length, 91, `Esperava 91 tribunais, veio ${TRIBUNAIS.length}`);
  assert.strictEqual(new Set(TRIBUNAIS).size, 91, 'Há aliases duplicados em TRIBUNAIS');
  for (const t of ['tjba', 'tjdft', 'tjes', 'tjms', 'tjto', 'trf1', 'trt1', 'tre-dft', 'stj', 'tjmmg']) {
    assert.ok(TRIBUNAIS.includes(t), `Alias ausente: ${t}`);
  }

  // 2. Roteamento CNJ
  assert.strictEqual(extrairApenasDigitos('0000001-11.2099.8.05.0001'), '00000011120998050001');
  assert.strictEqual(formatarNumeroCNJ('00000011120998050001'), '0000001-11.2099.8.05.0001');
  assert.strictEqual(identificarTribunalPorCNJ('0000001-11.2099.8.05.0001'), 'tjba');
  assert.strictEqual(identificarTribunalPorCNJ('00000000020268170001'), 'tjpe');
  assert.strictEqual(identificarTribunalPorCNJ('0000000-00.2024.8.12.0001'), 'tjms');
  assert.strictEqual(identificarTribunalPorCNJ('0000000-00.2024.8.27.0001'), 'tjto');
  assert.strictEqual(identificarTribunalPorCNJ('0000000-00.2024.8.07.0001'), 'tjdft');
  assert.strictEqual(identificarTribunalPorCNJ('0000000-00.2024.8.08.0001'), 'tjes');
  assert.strictEqual(identificarTribunalPorCNJ('0000832-35.2018.4.01.3202'), 'trf1');
  assert.strictEqual(identificarTribunalPorCNJ('0000001-00.2024.5.02.0001'), 'trt2');
  assert.strictEqual(identificarTribunalPorCNJ('0000001-00.2024.5.00.0000'), 'tst');
  assert.strictEqual(identificarTribunalPorCNJ('0000001-00.2024.6.07.0001'), 'tre-dft');
  assert.strictEqual(identificarTribunalPorCNJ('0000001-00.2024.9.13.0001'), 'tjmmg');
  assert.strictEqual(identificarTribunalPorCNJ('12345'), null);

  // 3. Normalização + baixa
  const fakeHit = {
    _source: {
      numeroProcesso: '00000011120998050001',
      tribunal: 'TJBA',
      grau: 'G1',
      classe: { nome: 'Procedimento Comum' },
      orgaoJulgador: { nome: '1ª Vara Cível' },
      dataAjuizamento: '20220115103000',
      movimentos: [
        { codigo: 1, nome: 'Distribuição', dataHora: '2022-01-15T10:30:00Z' },
        { codigo: 22, nome: 'Baixa Definitiva', dataHora: '2024-06-10T12:00:00Z' },
      ],
    },
  };
  assert.strictEqual(detectarBaixa(fakeHit._source, [fakeHit._source.movimentos[1]]), true);
  const norm = normalizarProcesso(fakeHit, 'tjba');
  assert.strictEqual(norm.numero, '0000001-11.2099.8.05.0001');
  assert.strictEqual(norm.situacao, 'INATIVO');
  assert.strictEqual(norm.dataAjuizamento, '15/01/2022');
  assert.strictEqual(norm.ultimaMovimentacao.nome, 'Baixa Definitiva');

  // 4. Testes das rotas HTTP locais (sem chamar rede externa)
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const root = await requestJson(baseUrl, 'GET', '/');
    assert.strictEqual(root.status, 200);
    assert.strictEqual(root.data.total_tribunais, 91);

    const health = await requestJson(baseUrl, 'GET', '/health');
    assert.strictEqual(health.status, 200);
    assert.strictEqual(health.data.ok, true);

    const appPage = await requestJson(baseUrl, 'GET', '/app');
    assert.strictEqual(appPage.status, 200);
    assert.ok(appPage.data.includes('JusSmart'));


    // PWA instalável: manifest, service worker, ícones e assetlinks
    const manifest = await requestJson(baseUrl, 'GET', '/manifest.json');
    assert.strictEqual(manifest.status, 200);
    assert.strictEqual(manifest.data.name, 'JusSmart — Dra. Rebecca Isabel');
    assert.strictEqual(manifest.data.start_url, '/app');
    assert.strictEqual(manifest.data.display, 'standalone');
    assert.ok(manifest.data.icons.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'));
    const sw = await requestJson(baseUrl, 'GET', '/sw.js');
    assert.strictEqual(sw.status, 200);
    assert.ok(String(sw.data).includes("jussmart-v1"));
    for (const icone of ['/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/apple-touch-icon.png']) {
      const r = await requestJson(baseUrl, 'GET', icone);
      assert.strictEqual(r.status, 200, icone);
    }
    const assetlinks = await requestJson(baseUrl, 'GET', '/.well-known/assetlinks.json');
    assert.strictEqual(assetlinks.status, 200);
    assert.ok(Array.isArray(assetlinks.data));
    assert.ok(appPage.data.includes('btnInstalarApp'));
    assert.ok(appPage.data.includes("register('/sw.js')"));

    // Bloqueia vazamento de server.js
    const leak = await requestJson(baseUrl, 'GET', '/server.js');
    assert.strictEqual(leak.status, 404);

    // Validações
    const empty = await requestJson(baseUrl, 'POST', '/api/buscar', {});
    assert.strictEqual(empty.status, 400);

    const badNum = await requestJson(baseUrl, 'POST', '/api/buscar', { tipo: 'numero', termo: '123' });
    assert.strictEqual(badNum.status, 400);

    // LGPD em /api/buscar e /consultar
    const lgpd1 = await requestJson(baseUrl, 'POST', '/api/buscar', { tipo: 'cpf', termo: '000.000.000-00' });
    assert.strictEqual(lgpd1.status, 200);
    assert.strictEqual(lgpd1.data.lgpdRestrito, true);
    assert.strictEqual(lgpd1.data.sucesso, false);

    // Busca paga por CPF removida: endpoint não existe mais
    const cpfRemovido = await requestJson(baseUrl, 'POST', '/api/cpf', { documento: '529.982.247-25' });
    assert.strictEqual(cpfRemovido.status, 404);

    const lgpd2 = await requestJson(baseUrl, 'POST', '/consultar', { tipo: 'nome', termo: 'Maria Silva' });
    assert.strictEqual(lgpd2.status, 200);
    assert.strictEqual(lgpd2.data._meta.lgpdRestrito, true);
  } finally {
    server.close();
  }

  console.log('Todos os testes do JusSmart passaram!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
