import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  Injector,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Params, Router } from '@angular/router';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideChevronDown,
  lucideDownload,
  lucideEllipsis,
  lucideHandshake,
  lucidePlus,
  lucideRefreshCw,
  lucideSearch,
  lucideServer,
  lucideUpload,
} from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import {
  HlmInputGroup,
  HlmInputGroupAddon,
  HlmInputGroupInput,
} from '@spartan-ng/helm/input-group';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { defer, EMPTY, firstValueFrom, forkJoin, Subject, tap } from 'rxjs';
import { catchError, debounceTime, finalize, map, startWith, switchMap } from 'rxjs/operators';

import { PageHeaderSlot } from '../../../../../../core/components/page-header/page-header-slot';
import { ReauthenticateDialog } from '../../../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../../../core/components/reauthenticate-dialog/reauthentication';
import { applicationErrorMessage } from '../../../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../../../core/feedback/confirm-service';
import { FacetedFilter } from '../../../../../../shared/components/faceted-filter/faceted-filter';
import { ListFilterReset } from '../../../../../../shared/components/list-filter-reset/list-filter-reset';
import { ToolbarFit } from '../../../../../../shared/directives/toolbar-fit';
import { saveBlob } from '../../../../../../shared/utils/download-file';
import { keywordMatchesQuery } from '../../../../../../shared/utils/table-query-state';
import {
  CreateServiceClientInputDto,
  ServiceAccessManifestDto,
  ServiceAccessSecretOutputDto,
  ServiceApiOutputDto,
  ServiceClientKind,
  ServiceClientOutputDto,
  UpdateServiceClientInputDto,
} from '../../../../dtos/open-application.dto';
import { OpenApplicationService } from '../../../../services/open-application-service';
import { SecretRevealDialog, SecretRevealKind } from '../secret-reveal-dialog/secret-reveal-dialog';
import { ServiceAccessImportDialog } from '../service-access-import-dialog/service-access-import-dialog';
import { ServiceClientEditDialog } from '../service-client-edit-dialog/service-client-edit-dialog';
import { ServiceClientTable } from '../service-client-table/service-client-table';

/**
 * 机器客户端页签：列表全量取回、按名称或 Client ID 与类别在页面上过滤（条件记在 URL 里）；
 * 写操作都经确认身份，会话不够新时弹出对话框后带证明重试。新建与重置后的密钥只显示一次。
 */
@Component({
  selector: 'app-service-clients-panel',
  imports: [
    NgIcon,
    HlmButton,
    PageHeaderSlot,
    ToolbarFit,
    ListFilterReset,
    HlmSpinner,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupAddon,
    ...HlmDropdownMenuImports,
    ...HlmTooltipImports,
    FacetedFilter,
    TranslocoDirective,
    ServiceClientTable,
    ServiceClientEditDialog,
    ServiceAccessImportDialog,
    SecretRevealDialog,
    ReauthenticateDialog,
  ],
  providers: [
    provideIcons({
      lucideChevronDown,
      lucideDownload,
      lucideEllipsis,
      lucideHandshake,
      lucidePlus,
      lucideRefreshCw,
      lucideSearch,
      lucideServer,
      lucideUpload,
    }),
  ],
  host: { class: 'flex flex-col gap-6' },
  templateUrl: './service-clients-panel.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceClientsPanel {
  private readonly service = inject(OpenApplicationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly confirmService = inject(ConfirmService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  protected readonly reauth = injectReauthentication();

  private readonly searchSubject = new Subject<string>();
  private readonly refreshRequests = new Subject<void>();
  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });

  readonly clients = signal<ServiceClientOutputDto[]>([]);
  /** 授权勾选用的服务 API 目录，与列表一起取。 */
  readonly apis = signal<ServiceApiOutputDto[]>([]);
  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);

  readonly searchQuery = signal(this.route.snapshot.queryParamMap.get('keyword') ?? '');
  readonly selectedKind = computed<ServiceClientKind | null>(() => {
    const kind = this.queryParams().get('kind');
    return kind === 'internal' || kind === 'partner' ? kind : null;
  });
  readonly hasActiveFilters = computed(
    () => this.searchQuery().trim().length > 0 || this.selectedKind() !== null,
  );
  readonly rows = computed(() => {
    const keyword = this.searchQuery().trim().toLowerCase();
    const kind = this.selectedKind();
    return this.clients().filter(
      (client) =>
        (!kind || client.kind === kind) &&
        (!keyword ||
          client.clientId.toLowerCase().includes(keyword) ||
          (client.displayName ?? '').toLowerCase().includes(keyword)),
    );
  });

  readonly editDialogVisible = signal(false);
  readonly editingClient = signal<ServiceClientOutputDto | null>(null);
  readonly createKind = signal<ServiceClientKind>('internal');

  readonly secretDialogVisible = signal(false);
  readonly secretValue = signal('');
  readonly secretKind = signal<SecretRevealKind>('created');
  readonly secretClient = signal<{ clientId: string; displayName?: string } | null>(null);
  // 仅防确认流程重入
  private readonly busyId = signal<string | null>(null);

  readonly importDialogVisible = signal(false);
  readonly exporting = signal(false);
  /** 导入新建的客户端密钥，逐个交给揭示弹窗；只在内存里排队，不进提示与日志。 */
  private pendingSecrets: { clientId: string; displayName: string | null; secret: string }[] = [];

  constructor() {
    this.searchSubject
      .pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef))
      .subscribe((keyword) => {
        if (!keywordMatchesQuery(keyword, this.route.snapshot.queryParamMap)) {
          this.updateQuery({ keyword: keyword.trim() || null }, true);
        }
      });
    effect(() => this.searchQuery.set(this.queryParams().get('keyword') ?? ''));

    this.refreshRequests
      .pipe(
        startWith(undefined),
        switchMap(() =>
          defer(() => {
            this.loading.set(true);
            return forkJoin([this.service.getServiceClients(), this.service.getServiceApis()]).pipe(
              catchError((error: unknown) => {
                // 失败一律清空，原位显示失败与重试（与列表一致）
                this.apis.set([]);
                this.clients.set([]);
                this.loadError.set(applicationErrorMessage(error));
                return EMPTY;
              }),
              finalize(() => this.loading.set(false)),
            );
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe(([clients, apis]) => {
        this.loadError.set(null);
        this.clients.set(clients);
        this.apis.set(apis);
      });
  }

  /** 空态「清除筛选」：清空类型与搜索并回写 URL，结果由已加载的数据本地恢复；待写回的搜索一并作废。 */
  clearFilters(): void {
    this.searchQuery.set('');
    this.searchSubject.next('');
    this.updateQuery({ keyword: null, kind: null });
  }

  onSearchQueryChange(value: string): void {
    this.searchQuery.set(value);
    this.searchSubject.next(value);
  }

  onKindChange(value: ServiceClientKind | null | undefined): void {
    this.updateQuery({ kind: value ?? null });
  }

  reloadList(): void {
    this.refreshRequests.next();
  }

  openCreateDialog(kind: ServiceClientKind): void {
    this.createKind.set(kind);
    this.editingClient.set(null);
    this.editDialogVisible.set(true);
  }

  openEditDialog(client: ServiceClientOutputDto): void {
    this.editingClient.set(client);
    this.editDialogVisible.set(true);
  }

  readonly handleSave = (data: CreateServiceClientInputDto | UpdateServiceClientInputDto) => {
    const editing = this.editingClient();
    return this.reauth
      .execute(() =>
        editing
          ? this.service.updateServiceClient(editing.id, data)
          : this.service.createServiceClient(data as CreateServiceClientInputDto),
      )
      .pipe(
        tap((result) => {
          this.notifySuccess(
            editing ? 'openApp.serviceClient.toast.updated' : 'openApp.serviceClient.toast.created',
          );
          this.editDialogVisible.set(false);
          if (result.clientSecret) {
            this.showSecret(result, result.clientSecret, 'created');
          }
          this.reloadList();
        }),
      );
  };

  async handleResetSecret(client: ServiceClientOutputDto): Promise<void> {
    if (this.busyId() !== null) return;
    this.busyId.set(client.id);
    try {
      const confirmed = await this.confirmService.open({
        message: this.transloco.translate('openApp.serviceClient.confirm.resetSecretMessage', {
          name: client.displayName || client.clientId,
        }),
        header: this.transloco.translate('openApp.confirm.resetSecretHeader'),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
        variant: 'destructive',
      });
      if (!confirmed) return;

      const result = await firstValueFrom(
        this.reauth.execute(() => this.service.resetServiceClientSecret(client.id)),
        { defaultValue: undefined },
      );
      if (!result) return;
      this.showSecret(client, result.clientSecret, 'reset');
      this.reloadList();
    } catch (error: unknown) {
      this.showRequestError(error);
    } finally {
      this.busyId.set(null);
    }
  }

  async handleDelete(client: ServiceClientOutputDto): Promise<void> {
    if (this.busyId() !== null) return;
    this.busyId.set(client.id);
    try {
      const confirmed = await this.confirmService.open({
        message: this.transloco.translate('openApp.serviceClient.confirm.deleteMessage', {
          name: client.displayName || client.clientId,
        }),
        header: this.transloco.translate('openApp.confirm.deleteHeader'),
        confirmText: this.transloco.translate('common.ok'),
        cancelText: this.transloco.translate('common.cancel'),
        variant: 'destructive',
      });
      if (!confirmed) return;

      const deleted = await firstValueFrom(
        this.reauth.execute(() =>
          this.service.deleteServiceClient(client.id).pipe(map(() => true)),
        ),
        { defaultValue: false },
      );
      if (!deleted) return;
      this.notifySuccess('openApp.serviceClient.toast.deleted');
      this.reloadList();
    } catch (error: unknown) {
      // 仍是某些服务 API 的所属客户端时，服务端把 API 名单写在错误说明里
      this.showRequestError(error);
    } finally {
      this.busyId.set(null);
    }
  }

  /** 下载当前环境的服务访问清单（不含密钥），格式化后便于在代码库里比对。 */
  exportManifest(): void {
    if (this.exporting()) return;
    this.exporting.set(true);
    this.service
      .exportServiceAccess()
      .pipe(
        finalize(() => this.exporting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (manifest) =>
          saveBlob(
            new Blob([`${JSON.stringify(manifest, null, 2)}\n`], { type: 'application/json' }),
            'service-access.json',
          ),
        error: (error: unknown) => this.showRequestError(error),
      });
  }

  openImportDialog(): void {
    this.importDialogVisible.set(true);
  }

  readonly previewManifest = (manifest: ServiceAccessManifestDto) =>
    this.service.previewServiceAccess(manifest).pipe(
      catchError((error: unknown) => {
        this.showRequestError(error);
        return EMPTY;
      }),
    );

  readonly handleImport = (manifest: ServiceAccessManifestDto) =>
    this.reauth
      .execute(() => this.service.importServiceAccess({ manifest }))
      .pipe(
        tap((result) => {
          this.notifySuccess('openApp.serviceAccess.toast.imported');
          this.importDialogVisible.set(false);
          this.reloadList();
          this.revealImportedSecrets(manifest, result.secrets);
        }),
        catchError((error: unknown) => {
          this.showRequestError(error);
          return EMPTY;
        }),
      );

  onSecretDialogVisibleChange(visible: boolean): void {
    if (!visible) {
      this.secretValue.set('');
      this.secretClient.set(null);
    }
    this.secretDialogVisible.set(visible);
    // 弹窗先按关闭渲染一次，再打开下一个，否则绑定值没变、弹窗不会重新打开
    if (!visible && this.pendingSecrets.length > 0) {
      afterNextRender(() => this.showNextSecret(), { injector: this.injector });
    }
  }

  private revealImportedSecrets(
    manifest: ServiceAccessManifestDto,
    secrets: ServiceAccessSecretOutputDto[],
  ): void {
    // 已提交，队列只以响应为准：文件里查不到显示名时弹窗回落到 Client ID
    const displayNames = manifestDisplayNames(manifest);
    this.pendingSecrets = secrets.map(({ clientId, clientSecret }) => ({
      clientId,
      displayName: displayNames.get(clientId) ?? null,
      secret: clientSecret,
    }));
    this.showNextSecret();
  }

  private showNextSecret(): void {
    const next = this.pendingSecrets.shift();
    if (next) {
      this.showSecret(next, next.secret, 'created');
    }
  }

  private showSecret(
    client: Pick<ServiceClientOutputDto, 'clientId' | 'displayName'>,
    secret: string,
    kind: SecretRevealKind,
  ): void {
    this.secretValue.set(secret);
    this.secretKind.set(kind);
    this.secretClient.set({
      clientId: client.clientId,
      displayName: client.displayName ?? undefined,
    });
    this.secretDialogVisible.set(true);
  }

  private updateQuery(queryParams: Params, replaceUrl = false): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl,
    });
  }

  private notifySuccess(key: string): void {
    toast.success(this.transloco.translate('common.success'), {
      description: this.transloco.translate(key),
    });
  }

  private showRequestError(error: unknown): void {
    toast.error(this.transloco.translate('common.requestError'), {
      description: applicationErrorMessage(error),
    });
  }
}

/** 原始文件里各客户端的显示名：服务端绑定时属性名不区分大小写，这里同样按不区分大小写读，读不到就不给。 */
function manifestDisplayNames(manifest: unknown): Map<string, string> {
  const names = new Map<string, string>();
  const clients = property(manifest, 'serviceClients');
  if (!Array.isArray(clients)) {
    return names;
  }
  for (const client of clients) {
    const clientId = property(client, 'clientId');
    const displayName = property(client, 'displayName');
    if (typeof clientId === 'string' && typeof displayName === 'string' && displayName.trim()) {
      names.set(clientId.trim(), displayName.trim());
    }
  }
  return names;
}

function property(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const key = Object.keys(value).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  return key === undefined ? undefined : (value as Record<string, unknown>)[key];
}
