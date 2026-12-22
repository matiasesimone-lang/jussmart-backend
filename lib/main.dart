import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;

void main() {
  runApp(const JusSmartApp());
}

class JusSmartApp extends StatelessWidget {
  const JusSmartApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'JusSmart',
      debugShowCheckedModeBanner: false,
      theme: ThemeData.dark().copyWith(
        scaffoldBackgroundColor: const Color(0xFF0F172A),
        colorScheme: const ColorScheme.dark(
          primary: Color(0xFF06B6D4),
          surface: Color(0xFF1E293B),
        ),
      ),
      home: const TelaPrincipalJusSmart(),
    );
  }
}

class ProcessoLocal {
  final String id;
  final String numero;
  final String tribunal;
  final String assunto;
  final String orgaoJulgador;
  final String ultimaMovimentacao;
  String situacao; // 'ATIVO' | 'INATIVO'

  ProcessoLocal({
    required this.id,
    required this.numero,
    required this.tribunal,
    required this.assunto,
    required this.orgaoJulgador,
    required this.ultimaMovimentacao,
    this.situacao = 'ATIVO',
  });
}

class TelaPrincipalJusSmart extends StatefulWidget {
  const TelaPrincipalJusSmart({super.key});

  @override
  State<TelaPrincipalJusSmart> createState() => _TelaPrincipalJusSmartState();
}

class _TelaPrincipalJusSmartState extends State<TelaPrincipalJusSmart> {
  int _abaAtiva = 1; // 0 = Minha Central, 1 = Busca Externa

  final TextEditingController _controladorBuscaExterna = TextEditingController();
  final TextEditingController _controladorFiltroCentral = TextEditingController();

  String _tipoConsulta = 'numero';
  String _filtroAbaCentral = 'TODOS';
  bool _carregando = false;
  bool _avisoLgpd = false;
  Map<String, dynamic> _resultadosBusca = {};
  String _resumoGeral = '';

  final List<ProcessoLocal> _processosCentral = [];

  final String _urlBackend = 'https://jussmart-backend.onrender.com/consultar';

  @override
  void dispose() {
    _controladorBuscaExterna.dispose();
    _controladorFiltroCentral.dispose();
    super.dispose();
  }

  void _mostrarAviso(String mensagem) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(mensagem)),
    );
  }

  Future<void> _copiarTexto(String texto) async {
    await Clipboard.setData(ClipboardData(text: texto));
    _mostrarAviso('Copiado: $texto');
  }

  Future<void> _executarBuscaExterna() async {
    final termo = _controladorBuscaExterna.text.trim();
    if (termo.isEmpty) {
      _mostrarAviso('Por favor, informe o termo para busca.');
      return;
    }

    setState(() {
      _carregando = true;
      _avisoLgpd = false;
      _resultadosBusca = {};
      _resumoGeral = '';
    });

    try {
      final response = await http
          .post(
            Uri.parse(_urlBackend),
            headers: {'Content-Type': 'application/json'},
            body: jsonEncode({
              'tipo': _tipoConsulta,
              'termo': termo,
              'numero_processo': termo,
            }),
          )
          .timeout(const Duration(seconds: 45));

      final dados = jsonDecode(response.body);
      if (response.statusCode == 200 && dados is Map<String, dynamic>) {
        setState(() {
          _resultadosBusca = dados;
          _gerarResumo(dados);
        });
      } else {
        final erro = dados is Map ? (dados['erro'] ?? 'Erro ${response.statusCode}') : 'Erro ${response.statusCode}';
        _mostrarAviso('Servidor: $erro');
      }
    } catch (e) {
      _mostrarAviso('Erro de conexão com o servidor (tente novamente em instantes): $e');
    } finally {
      if (mounted) {
        setState(() {
          _carregando = false;
        });
      }
    }
  }

  void _gerarResumo(Map<String, dynamic> dados) {
    final meta = dados['_meta'];
    if (meta is Map && meta['lgpdRestrito'] == true) {
      _avisoLgpd = true;
      _resumoGeral = (meta['aviso'] ??
              'A API pública do DataJud/CNJ não permite busca por CPF/Nome (LGPD).')
          .toString();
      return;
    }

    int totalProcessos = 0;
    int tribunaisComResultado = 0;
    int consultados = 0;
    int totalDisponivel = 91;
    String? aviso;

    if (meta is Map) {
      consultados = (meta['total_tribunais_consultados'] ?? 0) as int;
      totalDisponivel = (meta['total_disponivel'] ?? 91) as int;
      if (meta['aviso'] != null) aviso = meta['aviso'].toString();
    }

    dados.forEach((key, value) {
      if (key == '_meta') return;
      if (value is Map && value.containsKey('total_encontrado')) {
        final qtd = (value['total_encontrado'] ?? 0) as int;
        if (qtd > 0) {
          totalProcessos += qtd;
          tribunaisComResultado++;
        }
      }
    });

    if (totalProcessos > 0) {
      _resumoGeral =
          'Localizados $totalProcessos processo(s) em $tribunaisComResultado tribunal(ais) '
          '(de $totalDisponivel mapeados).';
    } else {
      _resumoGeral = aviso ??
          'Nenhum processo encontrado nos $consultados tribunal(ais) consultado(s).';
    }
  }

  void _salvarNaCentral(Map proc, String alias) {
    final numero = (proc['numero'] ?? proc['numeroProcesso'] ?? '').toString();
    if (numero.isEmpty) return;

    final digitosNovo = numero.replaceAll(RegExp(r'\D'), '');
    final jaExiste = _processosCentral.any(
      (p) => p.numero.replaceAll(RegExp(r'\D'), '') == digitosNovo,
    );
    if (jaExiste) {
      _mostrarAviso('Esse processo já está na Minha Central.');
      return;
    }

    final ultimaMov = proc['ultimaMovimentacao'] is Map
        ? proc['ultimaMovimentacao'] as Map
        : const {};
    final dataMov = (ultimaMov['data'] ?? 'N/A').toString();
    final nomeMov = (ultimaMov['nome'] ?? 'Sem registro').toString();

    setState(() {
      _processosCentral.insert(
        0,
        ProcessoLocal(
          id: DateTime.now().microsecondsSinceEpoch.toString(),
          numero: numero,
          tribunal: (proc['tribunal'] ?? alias).toString().toUpperCase(),
          assunto: (proc['classe'] ?? 'Processo DataJud').toString(),
          orgaoJulgador: (proc['orgaoJulgador'] ?? 'Não informado').toString(),
          ultimaMovimentacao: '$dataMov — $nomeMov',
          situacao: proc['situacao'] == 'INATIVO' ? 'INATIVO' : 'ATIVO',
        ),
      );
    });
    _mostrarAviso('Salvo na Minha Central (sessão atual)!');
  }

  void _abrirModalAdicionarProcesso() {
    final numCtrl = TextEditingController();
    final assuntoCtrl = TextEditingController();
    final orgaoCtrl = TextEditingController();
    final movCtrl = TextEditingController();
    String situacao = 'ATIVO';

    showDialog(
      context: context,
      builder: (ctx) {
        return StatefulBuilder(
          builder: (context, setModalState) {
            return AlertDialog(
              backgroundColor: const Color(0xFF1E293B),
              title: const Text(
                'Novo Processo',
                style: TextStyle(color: Colors.white, fontSize: 18),
              ),
              content: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    TextField(
                      controller: numCtrl,
                      keyboardType: TextInputType.number,
                      style: const TextStyle(color: Colors.white),
                      decoration: const InputDecoration(
                        labelText: 'Número do Processo (CNJ)',
                        labelStyle: TextStyle(color: Colors.white60),
                      ),
                    ),
                    TextField(
                      controller: assuntoCtrl,
                      style: const TextStyle(color: Colors.white),
                      decoration: const InputDecoration(
                        labelText: 'Assunto / Título',
                        labelStyle: TextStyle(color: Colors.white60),
                      ),
                    ),
                    TextField(
                      controller: orgaoCtrl,
                      style: const TextStyle(color: Colors.white),
                      decoration: const InputDecoration(
                        labelText: 'Tribunal / Vara',
                        labelStyle: TextStyle(color: Colors.white60),
                      ),
                    ),
                    const SizedBox(height: 8),
                    DropdownButtonFormField<String>(
                      initialValue: situacao,
                      dropdownColor: const Color(0xFF0F172A),
                      decoration: const InputDecoration(
                        labelText: 'Situação',
                        labelStyle: TextStyle(color: Colors.white60),
                      ),
                      items: const [
                        DropdownMenuItem(value: 'ATIVO', child: Text('Ativo')),
                        DropdownMenuItem(value: 'INATIVO', child: Text('Inativo / Arquivado')),
                      ],
                      onChanged: (val) => setModalState(() => situacao = val ?? 'ATIVO'),
                    ),
                    TextField(
                      controller: movCtrl,
                      style: const TextStyle(color: Colors.white),
                      decoration: const InputDecoration(
                        labelText: 'Anotação / Andamento',
                        labelStyle: TextStyle(color: Colors.white60),
                      ),
                    ),
                  ],
                ),
              ),
              actions: [
                TextButton(
                  onPressed: () => Navigator.of(ctx).pop(),
                  child: const Text('Cancelar'),
                ),
                ElevatedButton(
                  onPressed: () {
                    final numero = numCtrl.text.trim();
                    if (numero.isEmpty) {
                      _mostrarAviso('Informe o número do processo.');
                      return;
                    }
                    setState(() {
                      _processosCentral.insert(
                        0,
                        ProcessoLocal(
                          id: DateTime.now().microsecondsSinceEpoch.toString(),
                          numero: numero,
                          tribunal: 'CNJ',
                          assunto: assuntoCtrl.text.trim().isEmpty
                              ? 'Processo Cadastrado'
                              : assuntoCtrl.text.trim(),
                          orgaoJulgador: orgaoCtrl.text.trim().isEmpty
                              ? 'Não informado'
                              : orgaoCtrl.text.trim(),
                          ultimaMovimentacao: movCtrl.text.trim().isEmpty
                              ? 'Adicionado manualmente.'
                              : movCtrl.text.trim(),
                          situacao: situacao,
                        ),
                      );
                    });
                    Navigator.of(ctx).pop();
                  },
                  child: const Text('Guardar'),
                ),
              ],
            );
          },
        );
      },
    );
  }

  Widget _buildMinhaCentral() {
    final termo = _controladorFiltroCentral.text.trim().toLowerCase();
    final ativos = _processosCentral.where((p) => p.situacao == 'ATIVO').length;
    final inativos = _processosCentral.where((p) => p.situacao == 'INATIVO').length;

    final filtrados = _processosCentral.where((p) {
      final okAba = _filtroAbaCentral == 'TODOS' || p.situacao == _filtroAbaCentral;
      final okTexto = termo.isEmpty ||
          p.numero.toLowerCase().contains(termo) ||
          p.assunto.toLowerCase().contains(termo) ||
          p.orgaoJulgador.toLowerCase().contains(termo);
      return okAba && okTexto;
    }).toList();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ElevatedButton.icon(
          onPressed: _abrirModalAdicionarProcesso,
          style: ElevatedButton.styleFrom(
            backgroundColor: const Color(0xFF10B981),
            foregroundColor: Colors.white,
            padding: const EdgeInsets.symmetric(vertical: 12),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
          ),
          icon: const Icon(Icons.add),
          label: const Text(
            'Cadastrar Processo',
            style: TextStyle(fontWeight: FontWeight.bold),
          ),
        ),
        const SizedBox(height: 10),
        TextField(
          controller: _controladorFiltroCentral,
          onChanged: (_) => setState(() {}),
          style: const TextStyle(color: Colors.white),
          decoration: InputDecoration(
            hintText: 'Filtrar por nº, assunto ou vara...',
            hintStyle: const TextStyle(color: Colors.white38, fontSize: 13),
            prefixIcon: const Icon(Icons.filter_list, color: Color(0xFF06B6D4)),
            filled: true,
            fillColor: const Color(0xFF0F172A),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(10),
              borderSide: BorderSide.none,
            ),
          ),
        ),
        const SizedBox(height: 10),
        Wrap(
          alignment: WrapAlignment.center,
          spacing: 6,
          children: [
            ChoiceChip(
              label: Text('Todos (${_processosCentral.length})', style: const TextStyle(fontSize: 11)),
              selected: _filtroAbaCentral == 'TODOS',
              selectedColor: const Color(0xFF06B6D4),
              onSelected: (_) => setState(() => _filtroAbaCentral = 'TODOS'),
            ),
            ChoiceChip(
              label: Text('Ativos ($ativos)', style: const TextStyle(fontSize: 11)),
              selected: _filtroAbaCentral == 'ATIVO',
              selectedColor: const Color(0xFF10B981),
              onSelected: (_) => setState(() => _filtroAbaCentral = 'ATIVO'),
            ),
            ChoiceChip(
              label: Text('Inativos ($inativos)', style: const TextStyle(fontSize: 11)),
              selected: _filtroAbaCentral == 'INATIVO',
              selectedColor: const Color(0xFFEF4444),
              onSelected: (_) => setState(() => _filtroAbaCentral = 'INATIVO'),
            ),
          ],
        ),
        const SizedBox(height: 10),
        if (filtrados.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 20),
            child: Text(
              'Nenhum processo na Central ainda.\nCadastre acima ou salve a partir da Busca Externa.\n(Dica: persistência no celular requer armazenamento local futuro.)',
              textAlign: TextAlign.center,
              style: TextStyle(color: Colors.white54, fontSize: 12),
            ),
          )
        else
          ...filtrados.map((p) {
            final isAtivo = p.situacao == 'ATIVO';
            return Card(
              color: const Color(0xFF0F172A),
              margin: const EdgeInsets.symmetric(vertical: 5),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          p.tribunal,
                          style: const TextStyle(
                            color: Color(0xFF06B6D4),
                            fontWeight: FontWeight.bold,
                            fontSize: 12,
                          ),
                        ),
                        Text(
                          isAtivo ? 'ATIVO' : 'INATIVO',
                          style: TextStyle(
                            color: isAtivo ? Colors.greenAccent : Colors.redAccent,
                            fontWeight: FontWeight.bold,
                            fontSize: 11,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      p.assunto,
                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.bold, fontSize: 13),
                    ),
                    Text(
                      p.numero,
                      style: const TextStyle(color: Colors.cyanAccent, fontSize: 12),
                    ),
                    Text(
                      p.orgaoJulgador,
                      style: const TextStyle(color: Colors.white60, fontSize: 11),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'Andamento: ${p.ultimaMovimentacao}',
                      style: const TextStyle(color: Colors.white70, fontSize: 11),
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      children: [
                        TextButton.icon(
                          onPressed: () => _copiarTexto(p.numero),
                          icon: const Icon(Icons.copy, size: 15),
                          label: const Text('Copiar', style: TextStyle(fontSize: 11)),
                        ),
                        TextButton.icon(
                          onPressed: () {
                            setState(() {
                              p.situacao = isAtivo ? 'INATIVO' : 'ATIVO';
                            });
                          },
                          icon: const Icon(Icons.swap_horiz, size: 15),
                          label: Text(isAtivo ? 'Arquivar' : 'Reativar', style: const TextStyle(fontSize: 11)),
                        ),
                        TextButton.icon(
                          onPressed: () {
                            setState(() {
                              _processosCentral.removeWhere((item) => item.id == p.id);
                            });
                          },
                          icon: const Icon(Icons.delete_outline, size: 15, color: Colors.redAccent),
                          label: const Text('Remover', style: TextStyle(fontSize: 11, color: Colors.redAccent)),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            );
          }),
      ],
    );
  }

  Widget _buildBuscaExterna() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.center,
          spacing: 6.0,
          runSpacing: 6.0,
          children: [
            ChoiceChip(
              label: const Text('Nº Processo', style: TextStyle(fontSize: 11)),
              selected: _tipoConsulta == 'numero',
              onSelected: (_) => setState(() {
                _tipoConsulta = 'numero';
                _controladorBuscaExterna.clear();
              }),
              selectedColor: const Color(0xFF06B6D4),
            ),
            ChoiceChip(
              label: const Text('CPF / CNPJ', style: TextStyle(fontSize: 11)),
              selected: _tipoConsulta == 'cpf',
              onSelected: (_) => setState(() {
                _tipoConsulta = 'cpf';
                _controladorBuscaExterna.clear();
              }),
              selectedColor: const Color(0xFF06B6D4),
            ),
            ChoiceChip(
              label: const Text('Nome Parte', style: TextStyle(fontSize: 11)),
              selected: _tipoConsulta == 'nome',
              onSelected: (_) => setState(() {
                _tipoConsulta = 'nome';
                _controladorBuscaExterna.clear();
              }),
              selectedColor: const Color(0xFF06B6D4),
            ),
          ],
        ),
        const SizedBox(height: 12),
        TextField(
          key: ValueKey(_tipoConsulta),
          controller: _controladorBuscaExterna,
          keyboardType: _tipoConsulta == 'nome' ? TextInputType.text : TextInputType.number,
          inputFormatters: _tipoConsulta == 'cpf' ? [CpfCnpjInputFormatter()] : null,
          textCapitalization: _tipoConsulta == 'nome' ? TextCapitalization.words : TextCapitalization.none,
          style: const TextStyle(color: Colors.white),
          decoration: InputDecoration(
            labelText: _tipoConsulta == 'numero'
                ? 'Número do Processo (CNJ - 20 dígitos)'
                : _tipoConsulta == 'cpf'
                    ? 'CPF ou CNPJ'
                    : 'Nome Completo da Parte',
            labelStyle: const TextStyle(color: Colors.white60, fontSize: 13),
            hintText: _tipoConsulta == 'numero'
                ? 'Ex: 0000001-11.2099.8.05.0001'
                : _tipoConsulta == 'cpf'
                    ? 'Digite apenas números'
                    : 'Ex: Maria das Dores Silva',
            hintStyle: const TextStyle(color: Colors.white38, fontSize: 13),
            prefixIcon: const Icon(Icons.manage_search, color: Color(0xFF06B6D4)),
            filled: true,
            fillColor: const Color(0xFF0F172A),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(10),
              borderSide: BorderSide.none,
            ),
          ),
        ),
        const SizedBox(height: 12),
        ElevatedButton.icon(
          onPressed: _carregando ? null : _executarBuscaExterna,
          style: ElevatedButton.styleFrom(
            backgroundColor: const Color(0xFF06B6D4),
            foregroundColor: Colors.white,
            padding: const EdgeInsets.symmetric(vertical: 14),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(10),
            ),
          ),
          icon: _carregando
              ? const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2),
                )
              : const Icon(Icons.search),
          label: Text(
            _carregando ? 'Consultando DataJud...' : 'Buscar no DataJud (91 Tribunais)',
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.bold),
          ),
        ),
        if (_resumoGeral.isNotEmpty) ...[
          const SizedBox(height: 12),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(
              color: (_avisoLgpd ? const Color(0xFF78350F) : const Color(0xFF064E3B)).withValues(alpha: 0.6),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: _avisoLgpd ? const Color(0xFFF59E0B) : const Color(0xFF059669)),
            ),
            child: Row(
              children: [
                Icon(
                  _avisoLgpd ? Icons.info_outline : Icons.check_circle,
                  color: _avisoLgpd ? const Color(0xFFFBBF24) : const Color(0xFF34D399),
                  size: 18,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    _resumoGeral,
                    style: TextStyle(
                      color: _avisoLgpd ? const Color(0xFFFDE68A) : const Color(0xFFA7F3D0),
                      fontSize: 12,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
        if (_resultadosBusca.isNotEmpty) ...[
          const SizedBox(height: 12),
          ListView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            itemCount: _resultadosBusca.keys.length,
            itemBuilder: (context, index) {
              final alias = _resultadosBusca.keys.elementAt(index);
              if (alias == '_meta') return const SizedBox.shrink();
              final info = _resultadosBusca[alias];
              if (info is! Map) return const SizedBox.shrink();

              final total = (info['total_encontrado'] ?? 0) as int;
              final processos = info['processos'] is List ? info['processos'] as List : const [];

              if (total == 0) return const SizedBox.shrink();

              return Card(
                color: const Color(0xFF0F172A),
                margin: const EdgeInsets.symmetric(vertical: 4),
                child: ExpansionTile(
                  initiallyExpanded: true,
                  title: Text(
                    alias.toUpperCase(),
                    style: const TextStyle(
                      color: Color(0xFF06B6D4),
                      fontWeight: FontWeight.bold,
                      fontSize: 13,
                    ),
                  ),
                  subtitle: Text(
                    '$total processo(s) localizado(s)',
                    style: const TextStyle(color: Colors.white70, fontSize: 11),
                  ),
                  children: processos.map<Widget>((proc) {
                    if (proc is! Map) return const SizedBox.shrink();
                    final numero = (proc['numeroProcesso'] ?? 'N/A').toString();
                    final ultimaMov = proc['ultimaMovimentacao'] is Map
                        ? proc['ultimaMovimentacao'] as Map
                        : const {};
                    final dataMov = (ultimaMov['data'] ?? 'N/A').toString();
                    final nomeMov = (ultimaMov['nome'] ?? 'Sem registro').toString();

                    return Padding(
                      padding: const EdgeInsets.all(10.0),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Processo: $numero',
                            style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.white, fontSize: 13),
                          ),
                          const SizedBox(height: 4),
                          Text('Classe: ${proc['classe'] ?? 'Não informada'}', style: const TextStyle(color: Colors.white70, fontSize: 11)),
                          Text('Órgão: ${proc['orgaoJulgador'] ?? 'Não informado'}', style: const TextStyle(color: Colors.white60, fontSize: 11)),
                          Text('Ajuizamento: ${proc['dataAjuizamento'] ?? 'N/A'}', style: const TextStyle(color: Colors.white60, fontSize: 11)),
                          Text(
                            'Status: ${proc['status'] ?? 'Ativo'}',
                            style: TextStyle(
                              color: proc['status'] == 'Ativo' ? Colors.greenAccent : Colors.redAccent,
                              fontSize: 11,
                              fontWeight: FontWeight.bold,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text('Última Movimentação ($dataMov):', style: const TextStyle(color: Colors.amber, fontSize: 11, fontWeight: FontWeight.bold)),
                          Text(nomeMov, style: const TextStyle(color: Colors.white60, fontSize: 11)),
                          const SizedBox(height: 6),
                          Text('${proc['previsaoProximoAndamento'] ?? ''}', style: const TextStyle(color: Colors.cyanAccent, fontSize: 10, fontStyle: FontStyle.italic)),
                          const SizedBox(height: 6),
                          Wrap(
                            spacing: 8,
                            children: [
                              TextButton.icon(
                                onPressed: () => _copiarTexto(numero),
                                icon: const Icon(Icons.copy, size: 15),
                                label: const Text('Copiar Nº', style: TextStyle(fontSize: 11)),
                              ),
                              TextButton.icon(
                                onPressed: () => _salvarNaCentral(proc, alias),
                                icon: const Icon(Icons.bookmark_add_outlined, size: 15),
                                label: const Text('Salvar na Central', style: TextStyle(fontSize: 11)),
                              ),
                            ],
                          ),
                          const Divider(color: Colors.white24),
                        ],
                      ),
                    );
                  }).toList(),
                ),
              );
            },
          ),
        ],
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: const Color(0xFF0B132B),
      appBar: AppBar(
        backgroundColor: const Color(0xFF0B132B),
        elevation: 0,
        title: const Text(
          'JusSmart',
          style: TextStyle(
            fontSize: 26,
            fontWeight: FontWeight.bold,
            color: Colors.white,
          ),
        ),
        actions: const [
          Padding(
            padding: EdgeInsets.only(right: 16.0),
            child: Icon(Icons.balance, color: Color(0xFF06B6D4), size: 28),
          ),
        ],
      ),
      body: SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 14.0, vertical: 8.0),
        child: Container(
          decoration: BoxDecoration(
            color: const Color(0xFF1E293B).withValues(alpha: 0.85),
            borderRadius: BorderRadius.circular(20),
            border: Border.all(color: Colors.white10),
          ),
          padding: const EdgeInsets.all(16.0),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Center(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 6),
                  decoration: BoxDecoration(
                    gradient: const LinearGradient(
                      colors: [Color(0xFF3B82F6), Color(0xFF06B6D4)],
                    ),
                    borderRadius: BorderRadius.circular(30),
                  ),
                  child: const Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.balance, color: Colors.white, size: 18),
                      SizedBox(width: 8),
                      Text(
                        'JusSmart',
                        style: TextStyle(
                          color: Colors.white,
                          fontWeight: FontWeight.bold,
                          fontSize: 16,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 12),
              const Text(
                'Plataforma Processual',
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: Colors.white,
                  fontSize: 20,
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(height: 2),
              const Text(
                'Gestão de Processos e Consulta DataJud/CNJ',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white60, fontSize: 13),
              ),
              const SizedBox(height: 16),
              Row(
                children: [
                  Expanded(
                    child: ElevatedButton.icon(
                      onPressed: () => setState(() => _abaAtiva = 0),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: _abaAtiva == 0 ? const Color(0xFF06B6D4) : const Color(0xFF0F172A),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      icon: const Icon(Icons.assignment, size: 16),
                      label: const Text(
                        'Minha Central',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: ElevatedButton.icon(
                      onPressed: () => setState(() => _abaAtiva = 1),
                      style: ElevatedButton.styleFrom(
                        backgroundColor: _abaAtiva == 1 ? const Color(0xFF06B6D4) : const Color(0xFF0F172A),
                        foregroundColor: Colors.white,
                        padding: const EdgeInsets.symmetric(vertical: 12),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                      ),
                      icon: const Icon(Icons.search, size: 16),
                      label: const Text(
                        'Busca Externa',
                        style: TextStyle(fontSize: 11, fontWeight: FontWeight.bold),
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              if (_abaAtiva == 0) _buildMinhaCentral() else _buildBuscaExterna(),
            ],
          ),
        ),
      ),
    );
  }
}

class CpfCnpjInputFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(TextEditingValue oldValue, TextEditingValue newValue) {
    String text = newValue.text.replaceAll(RegExp(r'\D'), '');
    if (text.length > 14) text = text.substring(0, 14);

    String formatted = '';
    if (text.length <= 11) {
      for (int i = 0; i < text.length; i++) {
        if (i == 3 || i == 6) formatted += '.';
        if (i == 9) formatted += '-';
        formatted += text[i];
      }
    } else {
      for (int i = 0; i < text.length; i++) {
        if (i == 2 || i == 5) formatted += '.';
        if (i == 8) formatted += '/';
        if (i == 12) formatted += '-';
        formatted += text[i];
      }
    }

    return TextEditingValue(
      text: formatted,
      selection: TextSelection.collapsed(offset: formatted.length),
    );
  }
}
