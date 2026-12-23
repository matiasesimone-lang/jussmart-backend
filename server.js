const express = require('express');
const cors = require('cors');
const axios = require('axios');
const path = require('path');
const crypto = require('crypto');

const app = express();
app.use(cors());
app.use(express.json({ limit: '100kb' }));

const PORT = process.env.PORT || 3000;

// Chave pública publicada na Datajud-Wiki do CNJ (pode ser rotacionada a qualquer momento).
// Prefira configurar a variável de ambiente DATAJUD_API_KEY no Render.
const DEFAULT_PUBLIC_DATAJUD_KEY =
  'TXpyMllLSUJIOW84aDU4bldtY2M6ZnQxaTN0WkxRcENaanQzWU9aRGw2dw==';
const RAW_KEY = (process.env.DATAJUD_API_KEY || DEFAULT_PUBLIC_DATAJUD_KEY).trim();
const AUTH_HEADER = RAW_KEY.startsWith('APIKey ') ? RAW_KEY : `APIKey ${RAW_KEY}`;

const DATAJUD_BASE_URL = 'https://api-publica.datajud.cnj.jus.br';

// Estados mapeados pelo código TR da Resolução CNJ nº 65/2008
const ESTADOS_TR = {
  '01': 'ac', '02': 'al', '03': 'ap', '04': 'am', '05': 'ba',
  '06': 'ce', '07': 'dft', '08': 'es', '09': 'go', '10': 'ma',
  '11': 'mt', '12': 'ms', '13': 'mg', '14': 'pa', '15': 'pb',
  '16': 'pr', '17': 'pe', '18': 'pi', '19': 'rj', '20': 'rn',
  '21': 'rs', '22': 'ro', '23': 'rr', '24': 'sc', '25': 'se',
  '26': 'sp', '27': 'to',
};

const LINKS_PORTAIS = {
  tjba: 'https://pje.tjba.jus.br/pje/ConsultaPublica/listView.seam',
  tjpe: 'https://pje.tjpe.jus.br/1g/ConsultaPublica/listView.seam',
  tjsp: 'https://esaj.tjsp.jus.br/cpopg/open.do',
  tjrj: 'https://www3.tjrj.jus.br/consultaprocessual/',
  tjmg: 'https://www4.tjmg.jus.br/juridico/sf/proc_resultado.jsp',
  tjdft: 'https://pje.tjdft.jus.br/pje/ConsultaPublica/listView.seam',
  tjce: 'https://esaj.tjce.jus.br/cpopg/open.do',
  trf1: 'https://pje1g.trf1.jus.br/consultapublica/ConsultaPublica/listView.seam',
  trf2: 'https://eproc.trf2.jus.br/',
  trf3: 'https://pje1g.trf3.jus.br/pje/ConsultaPublica/listView.seam',
  trf4: 'https://www.trf4.jus.br/',
  trf5: 'https://pje.trf5.jus.br/pjeconsulta/ConsultaPublica/listView.seam',
  trf6: 'https://pje1g.trf6.jus.br/consultapublica/ConsultaPublica/listView.seam',
};

// Lista oficial completa (91 tribunais) — https://datajud-wiki.cnj.jus.br/api-publica/endpoints/
const TRIBUNAIS_SUPERIORES = ['tst', 'tse', 'stj', 'stm'];
const TRIBUNAIS_FEDERAIS = ['trf1', 'trf2', 'trf3', 'trf4', 'trf5', 'trf6'];
const TRIBUNAIS_ESTADUAIS = Object.values(ESTADOS_TR).map((uf) => `tj${uf}`);
const TRIBUNAIS_TRABALHO = Array.from({ length: 24 }, (_, i) => `trt${i + 1}`);
const TRIBUNAIS_ELEITORAIS = Object.values(ESTADOS_TR).map((uf) => `tre-${uf}`);
const TRIBUNAIS_MILITARES = ['tjmmg', 'tjmrs', 'tjmsp'];

const TRIBUNAIS = [
  ...TRIBUNAIS_SUPERIORES,
  ...TRIBUNAIS_FEDERAIS,
  ...TRIBUNAIS_ESTADUAIS,
  ...TRIBUNAIS_TRABALHO,
  ...TRIBUNAIS_ELEITORAIS,
  ...TRIBUNAIS_MILITARES,
];

const TRIBUNAIS_SET = new Set(TRIBUNAIS);

// Conjunto menor usado como fallback caso não seja possível identificar o tribunal pelo nº CNJ
const TRIBUNAIS_ESTADUAIS_E_FEDERAIS = [...TRIBUNAIS_ESTADUAIS, ...TRIBUNAIS_FEDERAIS];

function extrairApenasDigitos(valor) {
  return String(valor || '').replace(/\D/g, '');
}

function formatarNumeroCNJ(digitos) {
  const limpo = extrairApenasDigitos(digitos);
  if (limpo.length !== 20) return String(digitos || '');
  return limpo.replace(
    /^(\d{7})(\d{2})(\d{4})(\d{1})(\d{2})(\d{4})$/,
    '$1-$2.$3.$4.$5.$6'
  );
}

/**
 * Identifica o alias oficial do DataJud a partir dos 20 dígitos do número CNJ:
 * NNNNNNN-DD.AAAA.J.TR.OOOO
 */
function identificarTribunalPorCNJ(numeroProcesso) {
  const digitos = extrairApenasDigitos(numeroProcesso);
  if (digitos.length !== 20) return null;

  const j = digitos.slice(13, 14);
  const tr = digitos.slice(14, 16);

  if (j === '3') return 'stj';
  if (j === '4') {
    const trNum = parseInt(tr, 10);
    if (trNum >= 1 && trNum <= 6) return `trf${trNum}`;
    return null;
  }
  if (j === '5') {
    const trNum = parseInt(tr, 10);
    if (trNum === 0) return 'tst';
    if (trNum >= 1 && trNum <= 24) return `trt${trNum}`;
    return null;
  }
  if (j === '6') {
    if (tr === '00') return 'tse';
    const uf = ESTADOS_TR[tr];
    return uf ? `tre-${uf}` : null;
  }
  if (j === '7') return 'stm';
  if (j === '8') {
    const uf = ESTADOS_TR[tr];
    return uf ? `tj${uf}` : null;
  }
  if (j === '9') {
    if (tr === '13') return 'tjmmg';
    if (tr === '21') return 'tjmrs';
    if (tr === '26') return 'tjmsp';
    return null;
  }

  return null;
}

function linkConsultaTribunal(siglaOuAlias, numeroFormatado) {
  const key = String(siglaOuAlias || '')
    .toLowerCase()
    .replace(/^api_publica_/, '');
  if (LINKS_PORTAIS[key]) return LINKS_PORTAIS[key];
  const encoded = encodeURIComponent(numeroFormatado || key.toUpperCase());
  return `https://www.jusbrasil.com.br/busca?q=${encoded}`;
}

function formatarDataPtBR(valorData) {
  if (!valorData) return 'N/A';
  const raw = String(valorData);
  // DataJud às vezes devolve formato compacto YYYYMMDDHHmmss
  if (/^\d{14}$/.test(raw)) {
    const yyyy = raw.slice(0, 4);
    const mm = raw.slice(4, 6);
    const dd = raw.slice(6, 8);
    return `${dd}/${mm}/${yyyy}`;
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString('pt-BR');
}

function detectarBaixa(source, movimentosOrdenados) {
  if (source.baixa === true) return true;
  return movimentosOrdenados.slice(0, 10).some((m) => {
    const codigo = Number(m?.codigo);
    const nome = String(m?.nome || '').toLowerCase();
    return (
      codigo === 22 || // Baixa Definitiva (TPU/CNJ)
      codigo === 861 || // Arquivado Definitivamente
      nome.includes('baixa definitiva') ||
      nome.includes('arquivado definitivamente') ||
      nome.includes('arquivamento definitivo')
    );
  });
}

function normalizarProcesso(hit, alias) {
  const source = hit?._source || {};
  const movimentosBrutos = Array.isArray(source.movimentos) ? [...source.movimentos] : [];

  movimentosBrutos.sort((a, b) => new Date(b?.dataHora || 0) - new Date(a?.dataHora || 0));
  const ultimaMov = movimentosBrutos[0] || {};
  const baixado = detectarBaixa(source, movimentosBrutos);
  const numeroLimpo = source.numeroProcesso || '';
  const numeroFormatado = formatarNumeroCNJ(numeroLimpo);
  const tribunalSigla = (source.tribunal || alias).toUpperCase();
  const assuntos = Array.isArray(source.assuntos)
    ? source.assuntos.map((a) => a?.nome).filter(Boolean)
    : [];

  return {
    numero: numeroFormatado || numeroLimpo || 'Sem número registrado',
    numeroProcesso: numeroFormatado || numeroLimpo || 'Sem número registrado',
    numeroLimpo,
    tribunal: tribunalSigla,
    alias,
    grau: source.grau || 'N/A',
    classe: source.classe?.nome || 'Não informada',
    assuntos,
    orgaoJulgador: source.orgaoJulgador?.nome || 'Não informado',
    sistema: source.sistema?.nome || null,
    dataAjuizamento: formatarDataPtBR(source.dataAjuizamento),
    dataAtualizacao: formatarDataPtBR(source.dataHoraUltimaAtualizacao),
    status: baixado ? 'Inativo / Arquivado' : 'Ativo',
    situacao: baixado ? 'INATIVO' : 'ATIVO',
    ultimaMovimentacao: {
      nome: ultimaMov.nome || 'Sem movimentação recente registrada',
      data: formatarDataPtBR(ultimaMov.dataHora),
      orgaoJulgador: ultimaMov.orgaoJulgador?.nome || null,
    },
    // A API pública do DataJud não traz prazo processual; não inventar.
    prazos: null,
    avisoPrazos:
      'Prazo não informado pelo DataJud. Confira o prazo oficial no portal do tribunal/PJe.',
    movimentosRecentes: movimentosBrutos.slice(0, 5).map((m) => ({
      codigo: m?.codigo ?? null,
      nome: m?.nome || 'Movimentação',
      data: formatarDataPtBR(m?.dataHora),
    })),
    previsaoProximoAndamento: baixado
      ? 'Indício de baixa/arquivamento nas movimentações públicas.'
      : 'Consulte o portal do tribunal para prazos oficiais (o DataJud tem atraso de atualização).',
    linkConsulta: linkConsultaTribunal(alias, numeroFormatado || numeroLimpo),
  };
}

async function consultarTribunal(alias, numeroLimpo) {
  const url = `${DATAJUD_BASE_URL}/api_publica_${alias}/_search`;
  // Consulta enxuta: 1 resultado, sem contar total, só campos usados.
  // (term exato foi testado e deu 504; match é o exemplo oficial do CNJ.)
  const payload = {
    size: 1,
    track_total_hits: false,
    query: { match: { numeroProcesso: numeroLimpo } },
    _source: [
      'numeroProcesso', 'tribunal', 'grau', 'classe', 'assuntos',
      'orgaoJulgador', 'sistema', 'dataAjuizamento',
      'dataHoraUltimaAtualizacao', 'movimentos',
    ],
  };

  let ultimoErro = null;
  // O gateway do DataJud corta em ~60s (504) e a consulta costuma
  // responder em 40-55s quando responde: tentar de novo ajuda.
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    try {
      const response = await axios.post(url, payload, {
        headers: {
          Authorization: AUTH_HEADER,
          'Content-Type': 'application/json',
        },
        timeout: 70000,
      });
      const hits = response.data?.hits?.hits || [];
      // Shards falhando = resposta incompleta; tratar como erro p/ retry.
      const shards = response.data?._shards || {};
      if (shards.failed > 0 && hits.length === 0 && tentativa < 3) {
        ultimoErro = { httpStatus: null, erro: 'DataJud respondeu incompleto (shard falhou).' };
        continue;
      }
      const processos = hits.map((hit) => normalizarProcesso(hit, alias));
      return {
        alias,
        ok: true,
        status: hits.length > 0 ? 'sucesso' : 'sem_resultados',
        total_encontrado: hits.length,
        processos,
        tentativas: tentativa,
      };
    } catch (error) {
      const httpStatus = error.response?.status || null;
      ultimoErro = {
        httpStatus,
        erro:
          httpStatus === 401 || httpStatus === 403
            ? 'Chave pública do DataJud recusada/expirada (defina DATAJUD_API_KEY no servidor).'
            : error.code === 'ECONNABORTED' || httpStatus === 504
              ? 'Tempo limite esgotado ao consultar o tribunal.'
              : error.message,
      };
      if (httpStatus === 401 || httpStatus === 403) break;
    }
  }
  return {
    alias,
    ok: false,
    status: 'erro',
    httpStatus: ultimoErro?.httpStatus ?? null,
    erro: ultimoErro?.erro || 'Erro ao consultar o tribunal.',
    total_encontrado: 0,
    processos: [],
  };
}

async function executarEmLotes(itens, tamanhoLote, fn) {
  const saida = [];
  for (let i = 0; i < itens.length; i += tamanhoLote) {
    const lote = itens.slice(i, i + tamanhoLote);
    const parcial = await Promise.all(lote.map(fn));
    saida.push(...parcial);
  }
  return saida;
}

function mensagemLGPD(tipo) {
  const rotulo = tipo === 'cpf' ? 'CPF/CNPJ' : 'Nome da parte';
  return (
    `A API Pública do DataJud/CNJ não permite buscas por ${rotulo} ` +
    'em razão da LGPD e da Portaria CNJ nº 160/2020. ' +
    'Pesquise pelo número unificado do processo (20 dígitos) ou use os atalhos diretos para o PJe / Jusbrasil.'
  );
}

async function processarConsulta(reqBody) {
  const tipoRaw = String(reqBody?.tipo || 'numero').toLowerCase().trim();
  const valorBruto = String(
    reqBody?.termo ?? reqBody?.valor ?? reqBody?.numero_processo ?? ''
  ).trim();
  const tribunalExplicito = String(reqBody?.tribunal || '')
    .toLowerCase()
    .replace(/^api_publica_/, '')
    .trim();

  if (!valorBruto) {
    return {
      httpCode: 400,
      body: { erro: 'Termo de busca não fornecido.' },
    };
  }

  // Honestidade técnica: API pública do DataJud não indexa CPF/nome de partes (LGPD)
  if (tipoRaw === 'cpf' || tipoRaw === 'nome') {
    const aviso = mensagemLGPD(tipoRaw);
    return {
      httpCode: 200,
      body: {
        sucesso: false,
        lgpdRestrito: true,
        tipo: tipoRaw,
        aviso,
        total_encontrado: 0,
        total_tribunais_consultados: 0,
        processos: [],
        resultadosPorTribunal: {},
      },
    };
  }

  const numeroLimpo = extrairApenasDigitos(valorBruto);
  if (numeroLimpo.length !== 20) {
    return {
      httpCode: 400,
      body: {
        erro: 'Número de processo inválido. Informe os 20 dígitos do padrão CNJ (ex.: 0000001-11.2099.8.05.0001).',
      },
    };
  }

  // Roteamento inteligente: consulta 1 tribunal quando o nº CNJ ou o usuário indica o tribunal
  let alvos = [];
  let origemRota = 'cnj';

  if (tribunalExplicito && TRIBUNAIS_SET.has(tribunalExplicito)) {
    alvos = [tribunalExplicito];
    origemRota = 'manual';
  } else {
    const detectado = identificarTribunalPorCNJ(numeroLimpo);
    if (detectado && TRIBUNAIS_SET.has(detectado)) {
      alvos = [detectado];
      origemRota = 'cnj';
    } else {
      alvos = TRIBUNAIS_ESTADUAIS_E_FEDERAIS;
      origemRota = 'fallback_amplo';
    }
  }

  const respostas = await executarEmLotes(alvos, 8, (alias) =>
    consultarTribunal(alias, numeroLimpo)
  );

  const resultadosPorTribunal = {};
  const processos = [];
  const erros = [];

  for (const r of respostas) {
    const chaveLegada = `API_PUBLICA_${r.alias.toUpperCase()}`;
    resultadosPorTribunal[chaveLegada] = {
      alias: r.alias,
      status: r.status,
      total_encontrado: r.total_encontrado,
      processos: r.processos,
      ...(r.erro ? { erro: r.erro, httpStatus: r.httpStatus } : {}),
    };
    if (r.processos.length > 0) processos.push(...r.processos);
    if (!r.ok) erros.push({ tribunal: r.alias, httpStatus: r.httpStatus, erro: r.erro });
  }

  return {
    httpCode: 200,
    body: {
      sucesso: processos.length > 0,
      tipo: 'numero',
      numeroBuscado: formatarNumeroCNJ(numeroLimpo),
      origemRota,
      tribunaisConsultados: alvos,
      total_tribunais_consultados: alvos.length,
      total_disponivel: TRIBUNAIS.length,
      total_encontrado: processos.length,
      processos,
      erros,
      aviso:
        processos.length === 0
          ? erros.length > 0
            ? erros[0].erro
            : `Nenhum processo público encontrado em ${alvos.map((a) => a.toUpperCase()).join(', ')}. Processos em segredo de justiça ou muito recentes podem não constar no DataJud.`
          : null,
      resultadosPorTribunal,
    },
  };
}

// Cache em memória (6h) + consulta assíncrona: o DataJud pode levar
// minutos; a tela pergunta de novo em vez de ficar pendurada.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const cacheConsultas = new Map();
const consultasEmAndamento = new Map();

function chaveConsulta(reqBody) {
  const tipo = String(reqBody?.tipo || 'numero').toLowerCase().trim();
  if (tipo !== 'numero') return null;
  const digitos = extrairApenasDigitos(reqBody?.termo ?? reqBody?.valor ?? '');
  return digitos.length === 20 ? digitos : null;
}

async function buscarComCache(reqBody) {
  const chave = chaveConsulta(reqBody);
  if (!chave) return { httpCode: 200, body: null, sincrono: true };
  const cached = cacheConsultas.get(chave);
  const ttl = cached?.body?.erros?.length ? 2 * 60 * 1000 : CACHE_TTL_MS;
  if (cached && Date.now() - cached.quando < ttl) {
    return { httpCode: 200, body: { ...cached.body, cache: true } };
  }
  if (!consultasEmAndamento.has(chave)) {
    const job = processarConsulta(reqBody)
      .then((resultado) => {
        if (resultado.httpCode === 200) {
          cacheConsultas.set(chave, { quando: Date.now(), body: resultado.body });
        }
        return resultado;
      })
      .finally(() => consultasEmAndamento.delete(chave));
    consultasEmAndamento.set(chave, job);
  }
  return {
    httpCode: 202,
    body: {
      sucesso: false,
      consultando: true,
      numeroBuscado: formatarNumeroCNJ(chave),
      aviso:
        'Consultando o DataJud/CNJ. A base pública está lenta e pode levar alguns minutos; esta tela atualiza sozinha.',
      processos: [],
    },
  };
}


// ---- Busca por CPF/CNPJ via Vigilant (TrackJud) ----
// Não existe fonte oficial gratuita e automática por CPF: DataJud não
// indexa partes (LGPD), DJEN não aceita CPF, PDPJ é restrito e Jus.br/
// tribunais exigem login/captcha humano. A integração abaixo só funciona
// se VIGILANT_API_KEY estiver definida no ambiente do servidor (Render);
// a chave nunca vai para o repositório nem para o navegador.
const VIGILANT_BASE_URL = (
  process.env.VIGILANT_API_URL || 'https://vigilant.trackjud.com.br/api/v1'
).replace(/\/+$/, '');

function tribunaisVigilant() {
  const bruto = String(process.env.VIGILANT_COURTS || 'TJBA,TRF1');
  const lista = bruto.split(',').map((t) => t.trim().toUpperCase()).filter(Boolean);
  return lista.length ? lista.slice(0, 10) : ['TJBA', 'TRF1'];
}

function validarDocumento(digitos) {
  const d = extrairApenasDigitos(digitos);
  if (/^(\d)\1+$/.test(d)) return false;
  const dv = (base, pesos) => {
    const soma = base.split('').reduce((acc, n, i) => acc + Number(n) * pesos[i], 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  if (d.length === 11) {
    return dv(d.slice(0, 9), [10,9,8,7,6,5,4,3,2]) === Number(d[9]) &&
           dv(d.slice(0, 10), [11,10,9,8,7,6,5,4,3,2]) === Number(d[10]);
  }
  if (d.length === 14) {
    return dv(d.slice(0, 12), [5,4,3,2,9,8,7,6,5,4,3,2]) === Number(d[12]) &&
           dv(d.slice(0, 13), [6,5,4,3,2,9,8,7,6,5,4,3,2]) === Number(d[13]);
  }
  return false;
}

function normalizarProcessoVigilant(proc, tribunal) {
  const movimentos = Array.isArray(proc.movimentos) ? proc.movimentos : [];
  const parseData = (txt) => {
    const m = String(txt || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
    return m ? new Date(+m[3], +m[2] - 1, +m[1]).getTime() : 0;
  };
  const ultimo = [...movimentos].sort(
    (a, b) => parseData(b.data_movimento || b.data) - parseData(a.data_movimento || a.data)
  )[0];
  const numero = formatarNumeroCNJ(proc.numero_processo_unico || proc.numero || '');
  const sigla = String(tribunal || '').toUpperCase();
  return {
    numero,
    tribunal: sigla,
    grau: proc.instance ? `${proc.instance}ª instância` : '',
    classe: proc.classe || 'Procedimento Judicial',
    orgaoJulgador: proc.orgao_julgador || proc.vara || proc.orgao || 'Órgão não informado',
    dataAjuizamento: proc.distribuido_em || 'N/A',
    situacao: /baix|arquiv|encerr/i.test(proc.situacao || '') ? 'INATIVO' : 'ATIVO',
    status: proc.situacao || 'Em andamento',
    ultimaMovimentacao: ultimo
      ? { data: ultimo.data_movimento || ultimo.data || 'N/A', nome: ultimo.descricao || ultimo.nome || 'Movimentação' }
      : { data: 'N/A', nome: 'Sem movimentação informada pela fonte' },
    avisoPrazos: 'Prazo não informado pela fonte. Confira o prazo oficial no portal do tribunal/PJe.',
    linkConsulta: LINKS_PORTAIS[sigla.toLowerCase()] || '',
    partes: Array.isArray(proc.partes) ? proc.partes : [],
    valorCausa: proc.valor_causa || null,
    fonte: 'Vigilant (consulta pública do tribunal)',
  };
}

function normalizarConsultaVigilant(dados) {
  const consulta = dados?.data || dados || {};
  const tribunais = Array.isArray(consulta.courts) ? consulta.courts : [];
  const processos = [];
  const resumoTribunais = tribunais.map((t) => {
    const lista = Array.isArray(t.processes) ? t.processes : [];
    lista.forEach((proc) => processos.push(normalizarProcessoVigilant(proc, t.court)));
    return { tribunal: t.court, status: t.status || null, total: lista.length };
  });
  // A resposta 202 de criação NÃO traz campo status: traz
  // source:'processing' e tribunais 'queued' (OpenAPI do Vigilant).
  // Sem tratar isso, a tela lia o vazio inicial como "nenhum processo".
  const emAndamento = ['queued', 'processing', 'running', 'pending'];
  const consultando = consulta.source === 'processing' ||
    (consulta.status && consulta.status !== 'done') ||
    tribunais.some((t) => emAndamento.includes(t.status) || t.source === 'processing');
  const falhos = resumoTribunais.filter(
    (t) => t.status && !['done', 'completed', ...emAndamento].includes(t.status)
  );
  let aviso = null;
  if (!consultando && processos.length === 0) {
    aviso = falhos.length
      ? `A fonte não conseguiu consultar ${falhos.map((t) => t.tribunal).join(', ')} agora (tribunal indisponível ou erro na coleta). Tente de novo mais tarde ou use as consultas oficiais abaixo.`
      : 'Nenhum processo público encontrado para esse documento nos tribunais consultados. Processo em segredo de justiça ou em tribunal não consultado não aparece.';
  } else if (!consultando && falhos.length) {
    aviso = `Resultado parcial: ${falhos.map((t) => t.tribunal).join(', ')} não respondeu nesta consulta.`;
  }
  return {
    sucesso: processos.length > 0,
    consultando: Boolean(consultando),
    consultId: consulta.consult_id || consulta.id || null,
    status: consulta.status || (consultando ? 'processing' : null),
    parcial: Boolean(consulta.partial) || falhos.length > 0,
    total_encontrado: processos.length,
    processos,
    tribunais: resumoTribunais,
    aviso,
  };
}

// Cache (hash do documento, nunca o documento em claro) + limite por IP:
// cada busca consome créditos da conta do dono; não deixar drenarem.
const cacheCpf = new Map();
// Consulta em andamento por hash do documento: pesquisar de novo o mesmo
// documento retoma a mesma consulta (GET), sem criar outra nem gastar crédito.
const emAndamentoCpf = new Map();
const EM_ANDAMENTO_TTL_MS = 30 * 60 * 1000;
const acessosCpf = new Map();
function limitarCpf(req) {
  const ip = req.ip || req.socket?.remoteAddress || 'desconhecido';
  const agora = Date.now();
  const lista = (acessosCpf.get(ip) || []).filter((t) => agora - t < 60 * 60 * 1000);
  if (lista.length >= 10) return false;
  lista.push(agora);
  acessosCpf.set(ip, lista);
  return true;
}

async function chamarVigilant(metodo, caminho, corpo) {
  const chave = String(process.env.VIGILANT_API_KEY || '').trim();
  return axios({
    method: metodo,
    url: `${VIGILANT_BASE_URL}${caminho}`,
    data: corpo,
    timeout: 30000,
    validateStatus: () => true,
    headers: { Authorization: `Bearer ${chave}`, 'Content-Type': 'application/json' },
  });
}

function erroVigilant(resp) {
  if (resp.status === 401) return 'Chave do Vigilant recusada. Confira a variável VIGILANT_API_KEY no Render.';
  if (resp.status === 402) return 'Créditos do Vigilant acabaram. Recarregue na conta Vigilant ou use as consultas oficiais abaixo.';
  if (resp.status === 403) return 'Falta preencher a identificação da conta Vigilant antes da primeira consulta: abra vigilant.trackjud.com.br, toque em “Preencher agora” (ou Configurações → Identificação), complete os dados e tente de novo. A chave já está certa.';
  if (resp.status === 422) return 'Documento inválido para a fonte de consulta.';
  if (resp.status === 400) return 'Tribunal não aceito pela fonte de consulta. Confira VIGILANT_COURTS no Render.';
  return `A fonte de consulta por CPF respondeu erro ${resp.status}. Tente de novo ou use as consultas oficiais abaixo.`;
}


async function conferirConsultaCpf(consultId) {
  const resp = await chamarVigilant('GET', `/consults/${encodeURIComponent(consultId)}`);
  if (resp.status !== 200) return { erro: erroVigilant(resp) };
  return { body: normalizarConsultaVigilant(resp.data) };
}

async function processarConsultaCpf(reqBody) {
  const documento = extrairApenasDigitos(reqBody?.documento ?? reqBody?.termo ?? reqBody?.cpf ?? '');
  if (![11, 14].includes(documento.length) || !validarDocumento(documento)) {
    return { httpCode: 400, body: { sucesso: false, erro: 'CPF/CNPJ inválido. Confira os dígitos.' } };
  }
  if (!String(process.env.VIGILANT_API_KEY || '').trim()) {
    return {
      httpCode: 200,
      body: {
        sucesso: false,
        ativacaoPendente: true,
        total_encontrado: 0,
        processos: [],
        aviso:
          'A busca automática por CPF/CNPJ está preparada, mas ainda não foi ativada: ' +
          'falta criar a conta gratuita no Vigilant e colar a chave na variável ' +
          'VIGILANT_API_KEY do Render. Enquanto isso, use as consultas oficiais abaixo.',
      },
    };
  }
  const tribunais = tribunaisVigilant();
  const chaveCache = crypto.createHash('sha256').update(`${documento}|${tribunais.join(',')}`).digest('hex');
  const cached = cacheCpf.get(chaveCache);
  if (cached && Date.now() - cached.quando < CACHE_TTL_MS) {
    return { httpCode: 200, body: { ...cached.body, cache: true } };
  }
  // Retomada: já existe consulta rodando para este documento? Confere a
  // mesma (GET não gasta crédito) em vez de criar outra.
  const andamento = emAndamentoCpf.get(chaveCache);
  if (andamento && Date.now() - andamento.quando < EM_ANDAMENTO_TTL_MS) {
    const conf = await conferirConsultaCpf(andamento.consultId);
    if (conf.body) {
      const body = { ...conf.body, retomada: true };
      if (!body.consultando) {
        emAndamentoCpf.delete(chaveCache);
        if (body.total_encontrado > 0 && !body.parcial) {
          cacheCpf.set(chaveCache, { quando: Date.now(), body });
        }
      }
      return { httpCode: body.consultando ? 202 : 200, body };
    }
    // Não deu para conferir: não criar outra (gastaria crédito à toa).
    return { httpCode: 202, body: { sucesso: false, consultando: true, retomada: true, consultId: andamento.consultId, processos: [], aviso: 'A consulta anterior deste documento ainda está rodando na fonte. Aguarde e pesquise de novo — retomar não gasta crédito novo.' } };
  }
  if (andamento) emAndamentoCpf.delete(chaveCache);
  const resp = await chamarVigilant('POST', '/consults', { document: documento, courts: tribunais });
  if (resp.status !== 200 && resp.status !== 202) {
    return { httpCode: 200, body: { sucesso: false, processos: [], aviso: erroVigilant(resp) } };
  }
  const body = normalizarConsultaVigilant(resp.data);
  if (body.consultando && body.consultId) {
    emAndamentoCpf.set(chaveCache, { consultId: body.consultId, quando: Date.now() });
  }
  // Nunca cachear vazio/parcial: tribunal indisponível não pode virar
  // "nenhum processo" guardado por 6 horas.
  if (!body.consultando && body.total_encontrado > 0 && !body.parcial) {
    cacheCpf.set(chaveCache, { quando: Date.now(), body });
  }
  return { httpCode: resp.status === 202 ? 202 : 200, body };
}

// Health check padrão (mantido em / para compatibilidade com o Render)
app.get('/', (req, res) => {
  res.json({
    status: 'Servidor JusSmart ativo!',
    versao: '2.0.0',
    total_tribunais: TRIBUNAIS.length,
    app_web: '/app',
    usando_chave_env: Boolean(process.env.DATAJUD_API_KEY),
  });
});

app.get('/health', (req, res) => {
  res.json({ ok: true, total_tribunais: TRIBUNAIS.length, cpf_ativado: Boolean(String(process.env.VIGILANT_API_KEY || '').trim()) });
});

app.get('/tribunais', (req, res) => {
  res.json({
    total: TRIBUNAIS.length,
    superiores: TRIBUNAIS_SUPERIORES,
    federais: TRIBUNAIS_FEDERAIS,
    estaduais: TRIBUNAIS_ESTADUAIS,
    trabalho: TRIBUNAIS_TRABALHO,
    eleitorais: TRIBUNAIS_ELEITORAIS,
    militares: TRIBUNAIS_MILITARES,
  });
});

// Serve apenas os arquivos públicos do PWA (nunca expõe server.js nem package.json)
app.get('/app', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/manifest.json', (req, res) => {
  res.sendFile(path.join(__dirname, 'manifest.json'));
});

// Endpoint novo usado pelo index.html (formato normalizado)
app.post('/api/buscar', async (req, res) => {
  try {
    const assincrono = await buscarComCache(req.body);
    if (!assincrono.sincrono) {
      return res.status(assincrono.httpCode).json(assincrono.body);
    }
    const { httpCode, body } = await processarConsulta(req.body);
    return res.status(httpCode).json(body);
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno ao processar a consulta.' });
  }
});


// Busca por CPF/CNPJ (Vigilant). Sem chave no ambiente, explica a ativação.
app.post('/api/cpf', async (req, res) => {
  try {
    if (!limitarCpf(req)) {
      return res.status(429).json({ sucesso: false, processos: [], aviso: 'Muitas consultas por CPF deste aparelho em uma hora. Espere um pouco ou use as consultas oficiais.' });
    }
    const { httpCode, body } = await processarConsultaCpf(req.body);
    return res.status(httpCode).json(body);
  } catch (err) {
    return res.status(200).json({ sucesso: false, processos: [], aviso: 'Não foi possível falar com a fonte de consulta por CPF agora. Use as consultas oficiais abaixo.' });
  }
});

app.get('/api/cpf', async (req, res) => {
  try {
    const id = String(req.query.consult_id || '').trim();
    if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) return res.status(400).json({ erro: 'Consulta inválida.' });
    if (!String(process.env.VIGILANT_API_KEY || '').trim()) {
      return res.json({ sucesso: false, ativacaoPendente: true, processos: [], aviso: 'Busca por CPF ainda não ativada (falta VIGILANT_API_KEY no Render).' });
    }
    const conf = await conferirConsultaCpf(id);
    if (!conf.body) return res.json({ sucesso: false, processos: [], aviso: conf.erro });
    if (!conf.body.consultando) {
      for (const [k, v] of emAndamentoCpf) if (v.consultId === id) emAndamentoCpf.delete(k);
    }
    return res.json(conf.body);
  } catch (err) {
    return res.json({ sucesso: false, processos: [], aviso: 'Não foi possível conferir a consulta por CPF agora.' });
  }
});

// Endpoint legado mantido compatível com o app Flutter (mapa por tribunal + _meta)
app.post('/consultar', async (req, res) => {
  try {
    const { httpCode, body } = await processarConsulta(req.body);
    if (httpCode !== 200) {
      return res.status(httpCode).json(body);
    }
    return res.json({
      ...body.resultadosPorTribunal,
      _meta: {
        sucesso: body.sucesso,
        lgpdRestrito: Boolean(body.lgpdRestrito),
        aviso: body.aviso,
        tribunaisConsultados: body.tribunaisConsultados || [],
        total_tribunais_consultados: body.total_tribunais_consultados || 0,
        total_disponivel: TRIBUNAIS.length,
        total_encontrado: body.total_encontrado || 0,
        erros: body.erros || [],
      },
    });
  } catch (err) {
    return res.status(500).json({ erro: 'Erro interno ao processar a consulta.' });
  }
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`JusSmart API v2.0.0 rodando na porta ${PORT} (${TRIBUNAIS.length} tribunais mapeados)`);
  });
}

module.exports = {
  app,
  TRIBUNAIS,
  extrairApenasDigitos,
  formatarNumeroCNJ,
  identificarTribunalPorCNJ,
  normalizarProcesso,
  detectarBaixa,
  validarDocumento,
  normalizarProcessoVigilant,
  normalizarConsultaVigilant,
  processarConsultaCpf,
  emAndamentoCpf,
};
