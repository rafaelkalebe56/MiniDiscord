# MiniDiscord para Android

Aplicativo que abre o seu servidor MiniDiscord, com chamada em segundo plano e transmissão da tela do celular.

## Gerar o APK
Cada envio para a branch `main` gera o APK em **Actions**, no artefato `MiniDiscord-APK`.

## Usar
Na primeira abertura, cole o link `https` do servidor. No próprio celular do servidor, use `http://127.0.0.1:8080`. O botão voltar abre o menu para trocar o link.

## Requisitos
Android 8 ou mais novo. O som da transmissão exige Android 10 ou mais novo.

## Versionamento

O projeto começa a ser versionado na **1.0.1**, no formato `MAIOR.MENOR.CORREÇÃO`.

| Parte | Quando muda |
| --- | --- |
| `x.x.1` (correção) | Correção ou adição pequena e básica, sem muitas mudanças nem quebra relevante de compatibilidade. |
| `x.1.x` (menor) | Funcionalidade nova e maior, ou refatoração de blocos maiores. |
| `1.x.x` (maior) | Refatoração parcial ou total, com quebra de compatibilidade em partes maiores do código. |

### 1.1.2
- Corrige a conexão pelo endereço local e pelo link, e mostra o motivo quando falha

### 1.1.1
- Correções na transmissão de tela: ampliar, enquadramento, fluidez e som do celular (Android 10+)
- Notificação da chamada no estilo de ligação, selo de mensagens novas e silenciar todos
- Ajustes visuais em Ajustes, no player de áudio e no ícone de responder

### 1.1.0
- Ajustes e Dono no topo, barra de tarefas em vidro e telas com botão de voltar
- Animação e som de entrada do dono e sons da chamada iguais aos do site
- Gravação com onda, pausa e envio; reprodução com onda e toque para avançar
- Telas de banido, removido e sala trancada
- Ícones redesenhados

### 1.0.1
- Animação deslizante entre Entrar e Criar conta
- Ícone de cadeado e botão de mostrar ou esconder a senha
- Ajustes no efeito de vidro e nas cores da tela de entrada

## Licenças
Veja `THIRD_PARTY_LICENSES.md`.
