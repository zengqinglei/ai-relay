import { Pipe, PipeTransform } from '@angular/core';
import { Marked } from 'marked';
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
