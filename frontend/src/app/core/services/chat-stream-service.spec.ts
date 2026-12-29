import { HttpEventType, provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { ChatStreamFailure, ChatStreamService } from './chat-stream-service';

describe('ChatStreamService', () => {
  function open() {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    const next = vi.fn(),
      complete = vi.fn(),
      error = vi.fn();
    const subscription = TestBed.inject(ChatStreamService)
      .send('/stream', {})
      .subscribe({ next, complete, error });
    const request = TestBed.inject(HttpTestingController).expectOne('/stream');
    return { request, subscription, next, error, complete };
  }
  it('delivers complete events before the response ends without repeating cumulative progress', () => {
    const { request, next, complete, error } = open();
    const first = 'data: {"content":"one"}\r\n\r\ndata: {"cont';
    request.event({
      type: HttpEventType.DownloadProgress,
      loaded: first.length,
      partialText: first,
    });
    expect(next).toHaveBeenCalledWith({ content: 'one' });
    request.flush(`${first}ent":"two"}\n\ndata: [DONE]`);
    expect(next).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenLastCalledWith({ content: 'two' });
    expect(complete).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
  });
  it.each(['data: {"type":"Error"}', 'data: {}', 'data: {'])(
    'rejects errors and incomplete streams (%s)',
    (body) => {
      const { request, complete, error } = open();
      request.flush(body);
      expect(error).toHaveBeenCalledOnce();
      expect(complete).not.toHaveBeenCalled();
    },
  );
  it.each(['Relay:InvalidRequest', 'Relay:Unavailable', 'Relay:Unknown', undefined])(
    'exposes only request errors for chat and retains admin diagnostics (%s)',
    (code) => {
      const { request, error } = open();
      const content = '<strong>Check input</strong>';
      request.flush('data: ' + JSON.stringify({ type: 'Error', code, content }) + '\n\n');
      expect(error).toHaveBeenCalledOnce();
      const failure = error.mock.calls[0]?.[0] as ChatStreamFailure;
      expect(failure).toBeInstanceOf(ChatStreamFailure);
      expect(failure.event.content).toBe(content);
      expect(failure.publicMessage).toBe(code === 'Relay:InvalidRequest' ? content : undefined);
    },
  );
  it('cancels the active request on unsubscribe', () => {
    const { subscription, request } = open();
    subscription.unsubscribe();
    expect(request.cancelled).toBe(true);
  });
});
