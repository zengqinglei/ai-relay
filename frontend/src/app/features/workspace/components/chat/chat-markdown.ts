import { Pipe, PipeTransform } from '@angular/core';
import { Marked, Token } from 'marked';
// Ignore embedded HTML and remote Markdown images. Angular sanitizes HTML at binding time.
@Pipe({ name: 'chatMarkdown' })
export class ChatMarkdown implements PipeTransform {
  private readonly parser = new Marked({
    breaks: true,
    renderer: { html: () => '', image: () => '' },
  });
  transform(text: string) {
    return this.parser.parse(text, { async: false });
  }
}

/** 会话摘要只取可读文字，忽略链接目标、格式和列表标记。 */
@Pipe({ name: 'chatPreview' })
export class ChatPreview implements PipeTransform {
  private readonly parser = new Marked();
  transform(text?: string) {
    const plain = (tokens: Token[]): string =>
      tokens
        .map((token) => {
          if (token.type === 'list')
            return token.items.map((item: Token) => plain([item])).join(' ');
          if (token.type === 'html') return '';
          if ('tokens' in token && token.tokens?.length) return plain(token.tokens);
          return 'text' in token ? token.text : ' ';
        })
        .join(' ');
    return text ? plain(this.parser.lexer(text)).replace(/\s+/g, ' ').trim() : '';
  }
}
