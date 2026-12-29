import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed, toSignal, toObservable } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoDirective, TranslocoService, translateSignal } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucidePaperclip,
  lucideArrowUp,
  lucideSquare,
  lucideTrash2,
  lucidePencil,
  lucidePlus,
  lucideMessagesSquare,
  lucideCheck,
  lucideX,
} from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSelectImports } from '@spartan-ng/helm/select';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmTextarea } from '@spartan-ng/helm/textarea';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { Subscription, of, switchMap, catchError, firstValueFrom, finalize } from 'rxjs';

import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { ChatStreamFailure } from '../../../../core/services/chat-stream-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { ProviderGroupService } from '../../../../core/services/relay-service';
import { ListEmpty } from '../../../../shared/components/list-empty/list-empty';
import { ModelPicker } from '../../../../shared/components/model-picker/model-picker';
import { ImeGuard } from '../../../../shared/directives/ime-guard';
import { InlineDataPart } from '../../../../shared/dtos/chat-stream-event.dto';
import { AppDate } from '../../../../shared/pipes/app-date-pipe';
import { inlineImage } from '../../../../shared/utils/inline-image';
import {
  SendChatMessageInputDto,
  ChatSessionOutputDto,
  ChatMessageOutputDto,
  UpdateChatSessionInputDto,
} from '../../dtos/chat-session.dto';
import { ChatSessionService } from '../../services/chat-session-service';
import { ChatMarkdown, ChatPreview } from './chat-markdown';

@Component({
  selector: 'app-chat',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ModelPicker,
    ChatMarkdown,
    ChatPreview,
    ImeGuard,
    AppDate,
    TranslocoDirective,
    NgIcon,
    HlmButton,
    ...HlmTooltipImports,
    HlmInput,
    HlmTextarea,
    ...HlmSelectImports,
    HlmSkeleton,
    ListEmpty,
  ],
  providers: [
    provideIcons({
      lucidePaperclip,
      lucideArrowUp,
      lucideSquare,
      lucideTrash2,
      lucidePencil,
      lucidePlus,
      lucideMessagesSquare,
      lucideCheck,
      lucideX,
    }),
  ],
  templateUrl: './chat.html',
})
export class Chat {
  protected readonly preferences = inject(AccountPreferencesService);
  private readonly service = inject(ChatSessionService);
  private readonly feedback = inject(ConfirmService);
  private readonly layout = inject(LayoutService);
  private readonly t = inject(TranslocoService);
  private readonly owner = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly params = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  private readonly viewport = viewChild<ElementRef<HTMLElement>>('viewport');
  private pending?: Subscription;
  private readonly promptInput = viewChild<ElementRef<HTMLTextAreaElement>>('promptInput');
  private editedRequest?: SendChatMessageInputDto;
  protected readonly sessions = signal<ChatSessionOutputDto[]>([]);
  protected readonly messages = signal<
    (ChatMessageOutputDto & { failedRequest?: SendChatMessageInputDto; requestError?: string })[]
  >([]);
  protected readonly remaining = signal(0);
  protected readonly search = signal('');
  protected readonly filter = computed(() =>
    this.sessions().filter((s) =>
      s.title.toLowerCase().includes(this.search().trim().toLowerCase()),
    ),
  );
  protected readonly active = computed(() =>
    this.sessions().find((s) => s.id === this.params().get('session')),
  );
  private readonly id = computed(() => this.active()?.id);
  protected readonly draft = signal('');
  protected readonly editing = signal(false);
  protected readonly model = signal('');
  protected readonly loading = signal(false);
  protected readonly error = signal(false);
  protected readonly sending = signal(false);
  protected readonly files = signal<InlineDataPart[]>([]);
  protected readonly invalidFile = signal(false);
  protected readonly uploading = signal(false);
  protected readonly groups = toSignal(
    inject(ProviderGroupService)
      .visible()
      .pipe(catchError(() => of([]))),
    { initialValue: [] },
  );
  protected readonly group = computed(() => this.active()?.providerGroupId ?? '');
  private readonly automatic = translateSignal('chat.automatic', {}, { scope: 'chat' });
  protected readonly groupName = (value: string) =>
    this.groups().find((g) => g.id === value)?.name ?? this.automatic();
  protected readonly options = toSignal(
    toObservable(this.group).pipe(
      switchMap((g) => this.service.getModelOptions(g).pipe(catchError(() => of([])))),
    ),
    { initialValue: [] },
  );
  protected readonly modelNames = computed(() =>
    Array.from(new Set(this.options().map((item) => item.value))),
  );
  constructor() {
    const title = translateSignal('chat.title', {}, { scope: 'chat' });
    effect(() => this.layout.title.set(title()));
    effect(() => {
      this.model.set(this.active()?.modelId ?? '');
    });
    effect(() => {
      const id = this.id();
      this.stop();
      this.files.set([]);
      this.invalidFile.set(false);
      this.error.set(false);
      this.messages.set([]);
      this.remaining.set(0);
      this.editing.set(false);
      this.editedRequest = undefined;
      this.draft.set('');
      if (id) void this.load(id);
    });
    void this.start();
  }
  protected async start() {
    this.error.set(false);
    this.loading.set(true);
    try {
      const sessions = await firstValueFrom(this.service.getSessions());
      this.sessions.set(sessions);
      if (!this.active() && sessions[0]) this.select(sessions[0].id);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
  protected select(id?: string) {
    this.stop();
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: { session: id ?? null },
      queryParamsHandling: 'merge',
    });
  }
  protected async load(id: string, cursor?: string) {
    const area = cursor ? this.viewport()?.nativeElement : null;
    const height = area?.scrollHeight ?? 0;
    this.loading.set(true);
    this.error.set(false);
    try {
      const page = await firstValueFrom(
        this.service.getMessagePagedList(id, { limit: 30, cursorMessageId: cursor }),
      );
      if (this.id() !== id) return;
      this.remaining.set(Math.max(0, page.totalCount - page.items.length));
      this.messages.update((rows) => [...page.items, ...(cursor ? rows : [])]);
      this.scroll(cursor ? height : 0);
    } catch {
      if (this.id() === id) this.error.set(true);
    } finally {
      if (this.id() === id) this.loading.set(false);
    }
  }
  private scroll(previous = 0) {
    afterNextRender(
      () => {
        const el = this.viewport()?.nativeElement;
        if (el) el.scrollTop = el.scrollHeight - previous;
      },
      { injector: this.injector },
    );
  }
  protected async create() {
    if (this.loading() || this.sending()) return;
    this.error.set(false);
    this.loading.set(true);
    try {
      const item = await firstValueFrom(
        this.service.createSession({
          title: this.t.translate('chat.new'),
          modelId: this.options()[0]?.value ?? this.active()?.modelId ?? '',
          providerGroupId: this.group() || undefined,
        }),
      );
      this.sessions.update((rows) => [item, ...rows]);
      this.select(item.id);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
  protected changeGroup(value: unknown) {
    if (typeof value === 'string' && value !== (this.group() || 'auto'))
      void this.change(
        value === 'auto' ? { useAutoProviderGroup: true } : { providerGroupId: value },
      );
  }
  protected async change(patch: UpdateChatSessionInputDto) {
    const id = this.id();
    if (!id || this.sending() || this.loading()) return;
    if (
      (patch.title !== undefined && !patch.title.trim()) ||
      (patch.modelId !== undefined && !patch.modelId.trim())
    )
      return;
    this.loading.set(true);
    this.error.set(false);
    try {
      if (patch.providerGroupId || patch.useAutoProviderGroup) {
        const options = await firstValueFrom(this.service.getModelOptions(patch.providerGroupId));
        if (!options.some((option) => option.value === this.model()) && options[0])
          patch = { ...patch, modelId: options[0].value };
      }
      const row = await firstValueFrom(this.service.updateSession(id, patch));
      this.sessions.update((rows) => rows.map((s) => (s.id === id ? row : s)));
      this.editing.set(false);
    } catch {
      this.error.set(true);
    } finally {
      this.loading.set(false);
    }
  }
  protected async remove(item: ChatSessionOutputDto) {
    if (
      await this.feedback.open({
        owner: this.owner,
        variant: 'destructive',
        header: this.t.translate('chat.delete'),
        message: this.t.translate('chat.confirm', { name: item.title }),
        action: () => this.service.deleteSession(item.id),
      })
    ) {
      this.sessions.update((rows) => rows.filter((s) => s.id !== item.id));
      this.select(this.sessions()[0]?.id);
    }
  }
  protected stop() {
    this.pending?.unsubscribe();
    this.messages.update((rows) =>
      rows.filter(
        (row) =>
          row.failedRequest || row.content || row.reasoningContent || row.attachments?.length,
      ),
    );
  }
  protected readonly image = inlineImage;
  protected key(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.send();
    }
  }
  protected async attach(input: HTMLInputElement) {
    const files = Array.from(input.files ?? []),
      id = this.id();
    input.value = '';
    this.invalidFile.set(false);
    if (!files.length || !id) return;
    if (
      files.some(
        (file) =>
          !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type) || !file.size,
      )
    ) {
      this.invalidFile.set(true);
      return;
    }
    this.uploading.set(true);
    try {
      const items = await Promise.all(
        files.map(
          (file) =>
            new Promise<InlineDataPart>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () =>
                resolve({ mimeType: file.type, data: String(reader.result).split(',')[1] });
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(file);
            }),
        ),
      );
      if (this.id() === id) this.files.update((list) => [...list, ...items]);
    } catch {
      if (this.id() === id) this.invalidFile.set(true);
    } finally {
      this.uploading.set(false);
    }
  }
  protected removeFile(i: number) {
    this.files.update((files) => files.filter((_, index) => index !== i));
  }
  protected retry() {
    if (this.id()) void this.load(this.id()!);
    else void this.start();
  }
  protected editRequest(request: SendChatMessageInputDto) {
    if (this.draft() || this.files().length || this.uploading() || this.sending()) return;
    this.editedRequest = request;
    this.draft.set(request.content);
    this.files.set(request.attachments ?? []);
    this.promptInput()?.nativeElement.focus();
  }
  protected send(previous?: SendChatMessageInputDto) {
    const id = this.id(),
      content = previous?.content ?? this.draft().trim();
    if (!id || !content || this.loading() || this.sending() || this.uploading()) return;
    const attachments = previous
      ? previous.attachments
      : this.files().length
        ? this.files()
        : undefined;
    const resolvedRequest = previous ?? this.editedRequest;
    if (!previous) {
      this.editedRequest = undefined;
      this.files.set([]);
      this.draft.set('');
    }
    this.invalidFile.set(false);
    this.error.set(false);
    this.sending.set(true);
    const creationTime = new Date().toISOString();
    const reply = crypto.randomUUID();
    this.messages.update((rows) => [
      ...rows.flatMap((row) => {
        if (!resolvedRequest || row.failedRequest !== resolvedRequest) return [row];
        return row.content || row.reasoningContent || row.attachments?.length
          ? [{ ...row, failedRequest: undefined, requestError: undefined }]
          : [];
      }),
      { id: crypto.randomUUID(), content, attachments, sessionId: id, role: 'user', creationTime },
      { id: reply, sessionId: id, content: '', role: 'assistant', creationTime },
    ]);
    this.sessions.update((rows) => [
      ...rows
        .filter((s) => s.id === id)
        .map((s) => ({ ...s, lastMessagePreview: content.slice(0, 64) })),
      ...rows.filter((s) => s.id !== id),
    ]);
    this.scroll();
    this.pending = this.service
      .sendMessage(id, { content, attachments })
      .pipe(
        takeUntilDestroyed(this.owner),
        finalize(() => this.sending.set(false)),
      )
      .subscribe({
        next: (event) => {
          const el = this.viewport()?.nativeElement;
          const following = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          this.messages.update((rows) =>
            rows.map((row) =>
              row.id === reply
                ? {
                    ...row,
                    content:
                      row.content +
                      (event.isComplete || event.type === 'System' ? '' : (event.content ?? '')),
                    reasoningContent: (row.reasoningContent ?? '') + (event.reasoningContent ?? ''),
                    attachments: [...(row.attachments ?? []), ...(event.inlineData ?? [])],
                  }
                : row,
            ),
          );
          if (following) this.scroll();
        },
        error: (reason: unknown) => {
          const requestError =
            reason instanceof ChatStreamFailure ? reason.publicMessage : undefined;
          this.messages.update((rows) =>
            rows.map((row) =>
              row.id === reply
                ? { ...row, requestError, failedRequest: { content, attachments } }
                : row,
            ),
          );
          this.scroll();
        },
      });
  }
}
