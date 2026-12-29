# Mini Discord

Projeto criado para **compartilhar a tela** e conversar por um **chat sem limite de texto**, com voz, direto no navegador.

Ele foi rodado em um servidor simples, um **Moto G9** com Termux e Cloudflare Tunnel, e funcionou durante uns bons dias.

## Recursos

### Entrada do dono
Quando o proprietário entra na chamada, aparece uma animação com a foto dele, coroa, portal, raios, sons e vibração. A vibração depende do aparelho e do navegador.

### Controles do dono
- **Segurando (ou clicando com o botão direito) em uma pessoa:** silenciar para todos, kick e banir. Ao banir, é possível bloquear a criação de novas contas.
- **Botão Dono:** trancar a sala, ligar ou desligar o efeito de entrada, ver e excluir contas e desbanir.
- Excluir uma conta apaga as mensagens dela e libera o nome.

O servidor confere a permissão de dono nessas ações. O silenciamento é aplicado pelo app de cada pessoa, e o bloqueio por aparelho e rede pode ser contornado.

### Redução de ruído
No modo **Foco na voz**, o microfone usa RNNoise e um portão de ruído, e o cancelamento de eco do navegador continua ligado. Se o aparelho não suportar, o app usa o filtro do navegador. Para evitar eco, use fone.

Os arquivos ficam em `web/rnnoise/` e vêm da biblioteca [@sapphi-red/web-noise-suppressor](https://github.com/sapphi-red/web-noise-suppressor) 0.3.5 (licença MIT, em `web/rnnoise/LICENSE`).

## App para Android

No celular, para compartilhar a tela e ter uma experiência melhor, use o app.

1. Abra as [ações de compilação](https://github.com/rafaelkalebe56/MiniDiscordApp/actions) (é preciso estar logado no GitHub).
2. Escolha a compilação mais recente que deu certo (ícone verde).
3. Vá até o final da página, em **Artifacts**, e baixe **MiniDiscord-APK**.
4. Extraia o arquivo `.zip` e instale o APK que está dentro.

O app se conecta ao mesmo servidor: basta colar o link da sala.

- Repositório do app: [MiniDiscordApp](https://github.com/rafaelkalebe56/MiniDiscordApp)
- Ações de compilação (o APK fica disponível aqui): [Actions](https://github.com/rafaelkalebe56/MiniDiscordApp/actions)

## Como rodar no seu Android

Estes passos supõem que a pasta `MiniDiscord` está em **Downloads**.

### 1. Baixar as dependências
Abra o Termux e rode:

```bash
termux-setup-storage
pkg update && pkg upgrade
pkg install python git cloudflared
```

O projeto usa apenas a biblioteca padrão do Python, então não precisa de `pip install`.

### 2. Iniciar o projeto
```bash
cd ~/storage/downloads/MiniDiscord
bash start.sh
```

Depois abra `http://127.0.0.1:8080` no navegador do próprio celular. No primeiro acesso, use o código que aparece no Termux para criar a conta do proprietário.

Para parar o servidor, aperte `Ctrl` + `C`.

### 3. Acessar de fora com o Cloudflare Tunnel
1. Deixe o servidor rodando.
2. No Termux, deslize da borda esquerda e toque em **New session**.
3. Na nova sessão, rode:

```bash
cloudflared tunnel --url http://127.0.0.1:8080
```

4. Copie o endereço terminado em `trycloudflare.com` que aparecer e envie aos amigos.

Esse túnel rápido não precisa de conta na Cloudflare e é indicado para testes. O endereço muda cada vez que você o reinicia. Quem tiver o link pode criar uma conta, então compartilhe só com quem você confia.

Sem o túnel, o site abre apenas no próprio aparelho.

### Comandos úteis
O local da pasta pode mudar no seu aparelho. Use:

| Comando | O que faz |
|---|---|
| `ls` | Mostra os arquivos da pasta atual |
| `cd nome-da-pasta` | Entra em uma pasta |
| `cd ..` | Volta para a pasta anterior |

`cd` abre somente pastas. Para ler um arquivo, use `cat nome-do-arquivo`.

## Rodar no seu PC
O código é o mesmo. Muda apenas isto:

- **Dependências:** não use Termux. Instale o Python 3 pelo [python.org](https://www.python.org/downloads/) (no Windows, marque *Add Python to PATH*).
- **Pasta:** entre no local onde ela está, por exemplo `cd Downloads/MiniDiscord`.
- **Iniciar:** em vez de `bash start.sh`, rode `python app.py` (no Linux e no macOS, `python3 app.py`).
- **Cloudflared:** no Windows, `winget install --id Cloudflare.cloudflared`; no macOS, `brew install cloudflared`; no Linux, veja os [downloads da Cloudflare](https://developers.cloudflare.com/tunnel/downloads/).

Acesse `http://127.0.0.1:8080` e, para o túnel, use o mesmo comando do passo 3 em outro terminal.

## Rodar na nuvem
Este guia não cobre hospedagem na nuvem, porque os passos mudam de um serviço para outro. Use uma IA para ajudar nessa etapa, informando qual serviço escolheu.

## Versionamento

O projeto começa a ser versionado na **1.0.1**, no formato `MAIOR.MENOR.CORREÇÃO`.

| Parte | Quando muda |
| --- | --- |
| `x.x.1` (correção) | Correção ou adição pequena e básica, sem muitas mudanças nem quebra relevante de compatibilidade. |
| `x.1.x` (menor) | Funcionalidade nova e maior, ou refatoração de blocos maiores. |
| `1.x.x` (maior) | Refatoração parcial ou total, com quebra de compatibilidade em partes maiores do código. |

### 1.2.0
- Janelinha flutuante, ícone de olho com quem está assistindo e tela cheia deitada
- Volume salvo por pessoa, tela sempre ligada em chamada e reconexão automática
- Separadores por data e botão para voltar às mensagens novas
- Animações mais suaves

### 1.0.2
- Ícone de usuário no campo de nome do site

### 1.0.1
- Animação deslizante entre Entrar e Criar conta
- Ícone de cadeado e botão de mostrar ou esconder a senha
- Ajustes no efeito de vidro e nas cores da tela de entrada

## Créditos
- **Front-end:** GPT
- **Back-end:** feito por mim
- **Ideias novas e mudanças:** Claude e GPT
- **Ícones:** GPT e bibliotecas de ícones
- **Revisão do código:** inicialmente pelo GPT, depois pelo Claude
- **Testes automatizados:** Claude
