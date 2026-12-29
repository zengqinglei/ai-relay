import { HttpClient, HttpEventType } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { ChatStreamEvent } from '../../shared/dtos/chat-stream-event.dto';

export class ChatStreamFailure extends Error {
  constructor(readonly event: ChatStreamEvent) {
    super('Stream failed');
  }

  get publicMessage(): string | undefined {
    return this.event.code === 'Relay:InvalidRequest' && typeof this.event.content === 'string'
      ? this.event.content
      : undefined;
  }
}

/** Angular 的文本下载进度包含至今收到的全部内容。只解析新片段，保留跨分块的行。 */
@Injectable({ providedIn: 'root' })
export class ChatStreamService {
  private readonly http = inject(HttpClient);

  send(path: string, body: object): Observable<ChatStreamEvent> {
    return new Observable((observer) => {
      let offset = 0;
      let buffer = '';
      let done = false;
      const consume = (text: string, flush = false) => {
        buffer += text.slice(offset);
        offset = text.length;
        const lines = buffer.split(/\r?\n/);
        buffer = flush ? '' : (lines.pop() ?? '');
        for (const line of lines) {
          if (done || !line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') {
            done = true;
            break;
          }
          if (!data) continue;
          try {
            const event = JSON.parse(data) as ChatStreamEvent;
            if (event.type === 'Error') {
              done = true;
              observer.error(new ChatStreamFailure(event));
              return;
            }
            observer.next(event);
            if (event.isComplete) done = true;
          } catch {
            observer.error(new Error('Stream failed'));
            return;
          }
        }
      };
      const sub = this.http
        .post(path, body, {
          responseType: 'text',
          observe: 'events',
          reportProgress: true,
          headers: { Accept: 'text/event-stream' },
        })
        .subscribe({
          next: (event) => {
            if (event.type === HttpEventType.DownloadProgress && event.partialText !== undefined)
              consume(event.partialText);
            if (event.type === HttpEventType.Response) consume(event.body ?? '', true);
          },
          complete: () =>
            done ? observer.complete() : observer.error(new Error('Incomplete stream')),
          error: (reason: unknown) => observer.error(reason),
        });
      return () => sub.unsubscribe();
    });
  }
}
