# Exemplos da biblioteca de componentes

Cada par de capturas WebP mostra um exemplo da documentação pública em claro e escuro. A chave é o identificador completo do item. Assim, `@cupertinoui/accordion` usa as imagens em `cupertinoui/accordion-{light,dark}.webp` mesmo quando o projeto tem outro Accordion. A galeria carrega a imagem do tema ativo quando o cartão entra na área visível. O detalhe amplia a mesma captura. A versão instalada usa o TSX do projeto.

## Origens

- [CupertinoUI](https://www.cupertino-ui.com/registry) · exemplos gratuitos da [documentação dos componentes](https://www.cupertino-ui.com/docs/components/accordion).
- [shadcn/ui](https://ui.shadcn.com/docs/components) · exemplos da documentação Radix UI, com a demonstração de [Sidebar](https://ui.shadcn.com/view/radix-nova/sidebar-demo), o contêiner Example em [Button](https://ui.shadcn.com/preview/base/button-example) e os exemplos anteriores de [Form](https://v3.shadcn.com/docs/components/form) e [Toast](https://v3.shadcn.com/docs/components/toast).
- [Aceternity UI](https://ui.aceternity.com/interactions) · exemplos públicos de interações, Moving Line e Parallax Scroll 2 em `/live-preview/`. Essas páginas usam recursos externos indisponíveis no navegador isolado da captura automática.
- [Dice UI](https://diceui.com/docs/components/base/shortcuts-dialog) · controles de atalhos, [zoom da apresentação](https://diceui.com/docs/components/base/presentation#editing) e trechos de uso de [utilitários sem interface própria](https://diceui.com/docs/utilities/base/visually-hidden#usage). O script exibe o JSX como texto e preserva o título **Exemplo de uso** nos dois temas.

## Atualizar uma captura

Na raiz, com as dependências instaladas e o Google Chrome disponível, execute o [script de captura](../../../scripts/capture-registry-examples.mjs) com os identificadores desejados. O script visita as páginas públicas em um perfil temporário e substitui os dois arquivos de cada item informado.

```bash
node scripts/capture-registry-examples.mjs @cupertinoui/accordion @shadcn/accordion
node scripts/capture-registry-examples.mjs @aceternity/paper-plane-globe @diceui/shortcut-recorder @diceui/portal
```

Confira o enquadramento em ambos os temas. O script fica fora do build e da atualização do índice no aplicativo. O cadastro e a atualização também geram capturas locais para itens sem imagens incluídas, quando a documentação pública oferece um exemplo compatível. A captura com JavaScript exige autorização por registry e lote. Essas imagens ficam nos dados do aplicativo, fora desta pasta.
