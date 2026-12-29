import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { ChatStreamService } from '../../../core/services/chat-stream-service';
import { ChatStreamEvent } from '../../../shared/dtos/chat-stream-event.dto';
import { PagedResultDto } from '../../../shared/dtos/paged-result.dto';
import {
  ChatMessageOutputDto,
  ChatModelOptionOutputDto,
  ChatSessionOutputDto,
  CreateChatSessionInputDto,
  GetChatMessagePagedInputDto,
  SendChatMessageInputDto,
  UpdateChatSessionInputDto,
} from '../dtos/chat-session.dto';

@Injectable({
  providedIn: 'root',
})
export class ChatSessionService {
  private readonly http = inject(HttpClient);
  private readonly stream = inject(ChatStreamService);
  private readonly baseUrl = '/api/v1/chat-sessions';

  getSessions(): Observable<ChatSessionOutputDto[]> {
    return this.http.get<ChatSessionOutputDto[]>(this.baseUrl);
  }

  getSession(id: string): Observable<ChatSessionOutputDto> {
    return this.http.get<ChatSessionOutputDto>(`${this.baseUrl}/${encodeURIComponent(id)}`);
  }

  getMessagePagedList(
    sessionId: string,
    input: GetChatMessagePagedInputDto = {},
  ): Observable<PagedResultDto<ChatMessageOutputDto>> {
    let params = new HttpParams().set('limit', input.limit ?? 30);
    if (input.cursorMessageId) {
      params = params.set('cursorMessageId', input.cursorMessageId);
    }

    return this.http.get<PagedResultDto<ChatMessageOutputDto>>(
      `${this.baseUrl}/${encodeURIComponent(sessionId)}/messages`,
      { params },
    );
  }

  createSession(input: CreateChatSessionInputDto): Observable<ChatSessionOutputDto> {
    return this.http.post<ChatSessionOutputDto>(this.baseUrl, input);
  }

  updateSession(id: string, input: UpdateChatSessionInputDto): Observable<ChatSessionOutputDto> {
    return this.http.put<ChatSessionOutputDto>(`${this.baseUrl}/${encodeURIComponent(id)}`, input);
  }

  deleteSession(id: string): Observable<void> {
    return this.http.delete<void>(`${this.baseUrl}/${encodeURIComponent(id)}`);
  }

  getModelOptions(providerGroupId?: string) {
    return this.http.get<ChatModelOptionOutputDto[]>(`${this.baseUrl}/model-options`, {
      params: providerGroupId ? { providerGroupId } : {},
    });
  }
  sendMessage(sessionId: string, input: SendChatMessageInputDto): Observable<ChatStreamEvent> {
    return this.stream.send(`${this.baseUrl}/${encodeURIComponent(sessionId)}/messages`, input);
  }
}
