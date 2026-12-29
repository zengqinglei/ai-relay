import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslocoDirective, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucidePlus, lucideRefreshCw } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { defer, EMPTY, forkJoin, Subject, tap } from 'rxjs';
import { catchError, finalize, startWith, switchMap } from 'rxjs/operators';

import { PageHeaderSlot } from '../../../../../../core/components/page-header/page-header-slot';
import { ReauthenticateDialog } from '../../../../../../core/components/reauthenticate-dialog/reauthenticate-dialog';
import { injectReauthentication } from '../../../../../../core/components/reauthenticate-dialog/reauthentication';
import { applicationErrorMessage } from '../../../../../../core/errors/application-http-error';
import { ToolbarFit } from '../../../../../../shared/directives/toolbar-fit';
import {
  CreateServiceApiInputDto,
  ServiceApiOutputDto,
  ServiceClientOutputDto,
  UpdateServiceApiInputDto,
} from '../../../../dtos/open-application.dto';
import { OpenApplicationService } from '../../../../services/open-application-service';
import { ServiceApiEditDialog } from '../service-api-edit-dialog/service-api-edit-dialog';
import { ServiceApiTable } from '../service-api-table/service-api-table';

/**
 * 服务 API 页签：列表全量展示，新建与编辑经确认身份；没有删除，只能停用。
 * 机器客户端列表一起取，供选择所属客户端。
 */
@Component({
  selector: 'app-service-apis-panel',
  imports: [
    NgIcon,
    HlmButton,
    PageHeaderSlot,
    ToolbarFit,
    HlmSpinner,
    ...HlmTooltipImports,
    TranslocoDirective,
    ServiceApiTable,
    ServiceApiEditDialog,
    ReauthenticateDialog,
  ],
  providers: [provideIcons({ lucidePlus, lucideRefreshCw })],
  host: { class: 'flex flex-col gap-6' },
  templateUrl: './service-apis-panel.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceApisPanel {
  private readonly service = inject(OpenApplicationService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly transloco = inject(TranslocoService);
  protected readonly reauth = injectReauthentication();

  private readonly refreshRequests = new Subject<void>();

  readonly apis = signal<ServiceApiOutputDto[]>([]);
  readonly clients = signal<ServiceClientOutputDto[]>([]);
  readonly loading = signal(false);
  readonly loadError = signal<string | null>(null);

  readonly editDialogVisible = signal(false);
  readonly editingApi = signal<ServiceApiOutputDto | null>(null);

  constructor() {
    this.refreshRequests
      .pipe(
        startWith(undefined),
        switchMap(() =>
          defer(() => {
            this.loading.set(true);
            return forkJoin([this.service.getServiceApis(), this.service.getServiceClients()]).pipe(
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
      .subscribe(([apis, clients]) => {
        this.loadError.set(null);
        this.apis.set(apis);
        this.clients.set(clients);
      });
  }

  reloadList(): void {
    this.refreshRequests.next();
  }

  openCreateDialog(): void {
    this.editingApi.set(null);
    this.editDialogVisible.set(true);
  }

  openEditDialog(api: ServiceApiOutputDto): void {
    this.editingApi.set(api);
    this.editDialogVisible.set(true);
  }

  readonly handleSave = (data: CreateServiceApiInputDto | UpdateServiceApiInputDto) => {
    const editing = this.editingApi();
    return this.reauth
      .execute(() =>
        editing
          ? this.service.updateServiceApi(editing.name, data as UpdateServiceApiInputDto)
          : this.service.createServiceApi(data as CreateServiceApiInputDto),
      )
      .pipe(
        tap(() => {
          toast.success(this.transloco.translate('common.success'), {
            description: this.transloco.translate(
              editing ? 'openApp.serviceApi.toast.updated' : 'openApp.serviceApi.toast.created',
            ),
          });
          this.editDialogVisible.set(false);
          this.reloadList();
        }),
      );
  };
}
