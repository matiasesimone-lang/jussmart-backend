const assert = require('assert');
// Mock do Vigilant definido antes de carregar o servidor (sem rede externa)
process.env.VIGILANT_API_URL = 'http://127.0.0.1:18931/api/v1';
process.env.VIGILANT_API_KEY = 'chave-de-teste';
const http = require('http');
const {
  app,
  TRIBUNAIS,
  extrairApenasDigitos,
  formatarNumeroCNJ,
  identificarTribunalPorCNJ,
  normalizarProcesso,
  detectarBaixa,
  validarDocumento,
  normalizarConsultaVigilant,
  processarConsultaCpf,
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
          const isJson = (res.headers['content-type'] || '').includes('application/json');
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

    // CPF/CNPJ: validação e integração Vigilant sem chave (não chama rede)
    assert.strictEqual(validarDocumento('52998224725'), true);
    assert.strictEqual(validarDocumento('52998224726'), false);
    assert.strictEqual(validarDocumento('11222333000181'), true);
    const normCpf = normalizarConsultaVigilant({ data: { status: 'done', courts: [{ court: 'TJBA', status: 'done', processes: [{ numero_processo_unico: '0000001-11.2099.8.05.0001', classe: 'Procedimento Comum', situacao: 'Em andamento', distribuido_em: '15/01/2024', movimentos: [{ data_movimento: '01/03/2024', descricao: 'Juntada' }] }] }] } });
    assert.strictEqual(normCpf.total_encontrado, 1);
    assert.strictEqual(normCpf.processos[0].ultimaMovimentacao.nome, 'Juntada');
    // Regressão: 202 de criação não tem status, tem source processing + queued
    const norm202 = normalizarConsultaVigilant({ data: { consult_id: '550e8400-e29b-41d4-a716-446655440000', source: 'processing', courts: [{ court: 'TJBA', status: 'queued', system: 'pje' }, { court: 'TRF1', status: 'queued', system: 'pje' }] } });
    assert.strictEqual(norm202.consultando, true);
    assert.strictEqual(norm202.consultId, '550e8400-e29b-41d4-a716-446655440000');
    assert.strictEqual(norm202.aviso, null);
    const normFalha = normalizarConsultaVigilant({ data: { status: 'done', courts: [{ court: 'TJBA', status: 'exhausted', processes: [] }] } });
    assert.strictEqual(normFalha.consultando, false);
    assert.ok(/não conseguiu consultar TJBA/.test(normFalha.aviso));
    delete process.env.VIGILANT_API_KEY;
    const cpfSemChave = await requestJson(baseUrl, 'POST', '/api/cpf', { documento: '529.982.247-25' });
    assert.strictEqual(cpfSemChave.status, 200);
    assert.strictEqual(cpfSemChave.data.ativacaoPendente, true);
    const cpfInvalido = await requestJson(baseUrl, 'POST', '/api/cpf', { documento: '111.111.111-11' });
    assert.strictEqual(cpfInvalido.status, 400);

    // Retomada: pesquisar de novo o mesmo documento não cria outra consulta
    let postsVigilant = 0;
    let getsVigilant = 0;
    let coletaPronta = false;
    const mock = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST') {
        postsVigilant++;
        res.statusCode = 202;
        return res.end(JSON.stringify({ data: { consult_id: '550e8400-e29b-41d4-a716-446655440001', source: 'processing', courts: [{ court: 'TJBA', status: 'queued' }, { court: 'TRF1', status: 'queued' }] } }));
      }
      getsVigilant++;
      if (!coletaPronta) {
        return res.end(JSON.stringify({ data: { consult_id: '550e8400-e29b-41d4-a716-446655440001', status: 'processing', courts: [{ court: 'TJBA', status: 'processing' }, { court: 'TRF1', status: 'queued' }] } }));
      }
      return res.end(JSON.stringify({ data: { consult_id: '550e8400-e29b-41d4-a716-446655440001', status: 'done', courts: [{ court: 'TJBA', status: 'done', processes: [{ numero_processo_unico: '0000001-11.2099.8.05.0001', classe: 'Procedimento Comum', situacao: 'Em andamento', movimentos: [{ data_movimento: '01/03/2024', descricao: 'Juntada' }] }] }, { court: 'TRF1', status: 'done', processes: [] }] } }));
    });
    await new Promise((r) => mock.listen(18931, r));
    try {
      process.env.VIGILANT_API_KEY = 'chave-de-teste';
      const primeira = await processarConsultaCpf({ documento: '52998224725' });
      assert.strictEqual(primeira.body.consultando, true);
      const segunda = await processarConsultaCpf({ documento: '529.982.247-25' });
      assert.strictEqual(segunda.body.consultando, true);
      assert.strictEqual(segunda.body.retomada, true);
      assert.strictEqual(postsVigilant, 1, 'retomada não pode criar outra consulta (crédito)');
      coletaPronta = true;
      const terceira = await processarConsultaCpf({ documento: '52998224725' });
      assert.strictEqual(terceira.body.total_encontrado, 1);
      assert.strictEqual(postsVigilant, 1);
      assert.ok(getsVigilant >= 2);
    } finally {
      mock.close();
      delete process.env.VIGILANT_API_KEY;
    }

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
