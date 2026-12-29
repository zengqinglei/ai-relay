import { HttpEvent, HttpEventType, HttpHeaders, HttpResponse } from '@angular/common/http';
import { Observable, concat, from, map, concatMap, delay, of } from 'rxjs';

export class PreviewStream {
  constructor(
    private readonly chunks: string[],
    private readonly onComplete?: () => void,
    private readonly interruption?: 'error' | 'disconnect',
  ) {}
  events(): Observable<HttpEvent<unknown>> {
    let partialText = '';
    const events = from(this.chunks).pipe(
      concatMap((chunk) => of(chunk).pipe(delay(125))),
      map((chunk) => {
        partialText += `data: ${JSON.stringify({ type: 'Content', content: chunk })}\n\n`;
        return {
          type: HttpEventType.DownloadProgress as const,
          loaded: partialText.length,
          partialText,
        };
      }),
    );
    return concat(
      events,
      of(null).pipe(
        map(() => {
          if (this.interruption) {
            const ending = this.interruption === 'error' ? 'data: {"type":"Error"}\n\n' : '';
            return new HttpResponse({ body: partialText + ending });
          }
          this.onComplete?.();
          return new HttpResponse({
            body: `${partialText}data: [DONE]\n\n`,
            headers: new HttpHeaders({ 'Content-Type': 'text/event-stream' }),
          });
        }),
      ),
    );
  }
}
