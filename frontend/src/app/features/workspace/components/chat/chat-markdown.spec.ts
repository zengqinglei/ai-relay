import { ChatMarkdown, ChatPreview } from './chat-markdown';

describe('ChatMarkdown', () => {
  const markdown = new ChatMarkdown();

  it('renders text formatting, lists and code', () => {
    const html = markdown.transform('**hello**\n\n- item\n\n    `example`');
    expect(html).toContain('<strong>hello</strong>');
    expect(html).toContain('<li>');
    expect(html).toContain('<code>example</code>');
  });

  it('does not load remote images or interpret embedded HTML', () => {
    const html = markdown.transform('![image](https://example.invalid/image.png)\n\n<b>note</b>');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<b>');
  });
});

describe('ChatPreview', () => {
  it('strips list markers, emphasis and link destinations from the session preview', () => {
    expect(
      new ChatPreview().transform(
        '**AI Relay**\n\n- Usage trends\n- [Groups](https://example.invalid/)',
      ),
    ).toBe('AI Relay Usage trends Groups');
  });
});
