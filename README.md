# JusSmart — Central Processual & API DataJud/CNJ

Projeto **100% gratuito (0800)** e pensado para uso pelo **celular**:
- **Backend (`server.js`):** Node.js + Express com os **91 aliases oficiais** do DataJud/CNJ (`api_publica_*`) e **roteamento inteligente pelo nº CNJ** (consulta 1 tribunal direto em vez de disparar dezenas de requisições).
- **PWA Web (`index.html`):** servido em `/app` (ou aberto direto no navegador/GitHub Pages), com **Minha Central** salva no `localStorage`, busca externa, atalhos diretos para PJe/Jusbrasil e botão **Salvar** direto do resultado.
- **App Flutter (`lib/main.dart`):** cliente mobile compatível com o endpoint `/consultar`, com as abas **Minha Central** e **Busca Externa**.

## Rotas do backend

| Método | Rota | Uso |
|---|---|---|
| `GET` | `/` | Status do servidor (health check do Render) |
| `GET` | `/health` | Health check simples |
| `GET` | `/tribunais` | Lista dos 91 aliases oficiais mapeados |
| `GET` | `/app` | Interface web PWA (`index.html`) |
| `POST` | `/api/buscar` | Busca normalizada usada pelo `index.html` |
| `POST` | `/consultar` | Busca compatível com o app Flutter (`_meta` + mapa por tribunal) |

## Configuração no Render (plano grátis)

- **Build command:** `npm install`
- **Start command:** `npm start`
- **Variável recomendada:** `DATAJUD_API_KEY` (pegue a chave pública vigente em [Datajud-Wiki / Acesso](https://datajud-wiki.cnj.jus.br/api-publica/acesso/) — o CNJ pode rotacionar a chave a qualquer momento).

## Sobre buscas por CPF/CNPJ e Nome (LGPD)

Por força da **LGPD** e da **Portaria CNJ nº 160/2020**, a API Pública do DataJud não indexa nem retorna CPF/CNPJ ou nome completo de partes. Quando o usuário escolhe **CPF/CNPJ** ou **Nome**, o JusSmart informa isso claramente e oferece atalhos de 1 toque para o **PJe** e **Jusbrasil**.

## Privacidade (aviso importante)

Este repositório é **público**. Se os processos de exemplo em `baseInicial` no `index.html` forem dados reais que você não quer expor, torne o repositório privado ou substitua por números fictícios.

## Testes rápidos

```bash
npm test
```
