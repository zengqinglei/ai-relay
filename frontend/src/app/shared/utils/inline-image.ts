import { InlineDataPart } from '../dtos/chat-stream-event.dto';

/** Render inline images or same-origin paths without contacting third-party hosts. */
export function inlineImage(part: InlineDataPart) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(part.mimeType)) return '';
  if (part.data) return `data:${part.mimeType};base64,${part.data}`;
  if (!part.url?.startsWith('/')) return '';
  try {
    const url = new URL(part.url, location.origin);
    return url.origin === location.origin ? url.href : '';
  } catch {
    return '';
  }
}
