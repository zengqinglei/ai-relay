import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  DestroyRef,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { TranslocoDirective, translateSignal, TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideKeyRound,
  lucideRefreshCw,
  lucideEye,
  lucidePlus,
  lucideEllipsis,
  lucidePencil,
} from '@ng-icons/lucide';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSheetImports } from '@spartan-ng/helm/sheet';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { ColumnDef } from '@tanstack/angular-table';
import { of, catchError, map, switchMap, startWith, distinctUntilChanged } from 'rxjs';

import { PageHeader } from '../../../../core/components/page-header/page-header';
import { RelayTable } from '../../../../core/components/relay-table/relay-table';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { injectPreviewLabels } from '../../../../core/mock/preview-account';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { ListFilterReset } from '../../../../shared/components/list-filter-reset/list-filter-reset';
import { StatPanel } from '../../../../shared/components/stat-panel/stat-panel';
import { StatusSegmentFilter } from '../../../../shared/components/status-segment-filter/status-segment-filter';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { ColumnValue } from '../../../../shared/directives/column-value';
import { ToolbarFit } from '../../../../shared/directives/toolbar-fit';
import { AppDate } from '../../../../shared/pipes/app-date-pipe';
import { AppNumber } from '../../../../shared/pipes/app-number-pipe';
import { columnType } from '../../../../shared/utils/table-column-meta';
import { AppTableFeatures } from '../../../../shared/utils/table-features';
import { smViewportSignal } from '../../../../shared/utils/table-viewport';
import { ApiKeyOutputDto } from '../../dtos/subscription.dto';
import { SubscriptionService } from '../../services/relay-service';
import { injectRelayList } from '../../utils/relay-list';
import { SubscriptionEditor } from './widgets/subscriptions-editor/subscriptions-editor';

@Component({
  selector: 'app-subscriptions',
  imports: [
    PageHeader,
    RelayTable,
    TranslocoDirective,
    NgIcon,
    HlmBadge,
    HlmButton,
    HlmInput,
    ...HlmTooltipImports,
    ListFilterReset,
    StatusSegmentFilter,
    ColumnValue,
    ToolbarFit,
    AppDate,
    AppNumber,
    StatPanel,
    ...HlmSheetImports,
    ...HlmDropdownMenuImports,
    SubscriptionEditor,
  ],
  providers: [
    provideIcons({
      lucideKeyRound,
      lucideRefreshCw,
      lucideEye,
      lucidePlus,
      lucideEllipsis,
      lucidePencil,
    }),
  ],
  templateUrl: './subscriptions.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Subscriptions {
  protected readonly preview = injectPreviewLabels();
  private readonly service = inject(SubscriptionService);
  private readonly route = inject(ActivatedRoute);
  private readonly layout = inject(LayoutService);
  protected readonly mine = this.route.snapshot.data['mine'] === true;
  protected readonly preferences = inject(AccountPreferencesService);
  protected readonly locale = this.preferences.displayLocale;
  protected readonly zone = this.preferences.timeZone;
  protected readonly list = injectRelayList(
    (p) => {
      const keyword = p.get('keyword')?.trim();

      const flag = p.get('isActive');
      return {
        ...(keyword ? { keyword } : {}),
        ...(this.mine ? { onlyCurrentUser: true } : {}),

        ...(flag === 'true' || flag === 'false' ? { isActive: flag === 'true' } : {}),
      };
    },
    (query) => this.service.list(query),
  );
  protected readonly params = this.list.params;
  private readonly filters = ['keyword', 'isActive'];
  protected readonly filtered = computed(() => this.filters.some((key) => this.params().has(key)));
  protected reset() {
    this.list.navigate({ ...Object.fromEntries(this.filters.map((k) => [k, null])), page: 1 });
  }
  protected readonly labels: Record<string, string> = {
    name: 'subscriptions.name',
    status: 'subscriptions.status',
    owner: 'subscriptions.owner',
    bindings: 'subscriptions.bindings',
    today: 'subscriptions.today',
    cost: 'subscriptions.cost',
    expires: 'subscriptions.expires',
  };
  protected readonly columns: ColumnDef<AppTableFeatures, ApiKeyOutputDto>[] = [
    { id: 'name', ...columnType('title', { priority: 'secondary', detail: true }) },
    { id: 'status', ...columnType('status', { priority: 'primary', detail: true }) },
    { id: 'owner', ...columnType('text', { priority: 'tertiary', detail: true }) },
    { id: 'bindings', ...columnType('text', { priority: 'secondary', detail: true }) },
    { id: 'today', ...columnType('count', { priority: 'secondary', detail: true }) },
    { id: 'cost', ...columnType('amount', { priority: 'tertiary', detail: true }) },
    { id: 'expires', ...columnType('datetime', { priority: 'tertiary', detail: true }) },
    { id: 'actions', ...columnType('actions', { slots: 3 }) },
  ];
  constructor() {
    const title = translateSignal(
      this.mine ? 'subscriptions.mine' : 'subscriptions.title',
      {},
      { scope: 'subscriptions' },
    );
    effect(() => this.layout.title.set(title()));
  }

  private readonly auth = inject(AuthorizationService);
  private readonly confirm = inject(ConfirmService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly t = inject(TranslocoService);
  protected readonly canCreate = computed(
    () => this.mine || this.auth.has(PERMISSIONS.subscriptions.create),
  );
  protected readonly canUpdate = computed(
    () => this.mine || this.auth.has(PERMISSIONS.subscriptions.update),
  );
  protected readonly canDelete = computed(
    () => this.mine || this.auth.has(PERMISSIONS.subscriptions.delete),
  );
  protected readonly desktop = smViewportSignal();
  protected readonly editing = signal<ApiKeyOutputDto | null | undefined>(undefined);
  protected async change(row: ApiKeyOutputDto, action: 'delete' | 'enable' | 'disable') {
    const header = this.t.translate(`subscriptions.${action}`);
    if (
      await this.confirm.open({
        owner: this.destroyRef,
        variant: action === 'enable' ? 'default' : 'destructive',
        header,
        message: this.t.translate('subscriptions.confirm', { name: row.name, action: header }),
        action: () =>
          action !== 'delete'
            ? this.service.toggle(row.id, action === 'enable')
            : this.service.remove(row.id),
      })
    )
      this.list.refresh.next();
  }

  protected readonly metrics = toSignal(
    this.list.refresh.pipe(
      startWith(undefined),
      switchMap(() =>
        this.mine ? of(null) : this.service.metrics().pipe(catchError(() => of(null))),
      ),
    ),
  );
  protected expired(row: ApiKeyOutputDto) {
    return !!row.expiresAt && Date.parse(row.expiresAt) <= Date.now();
  }
  protected readonly reveal = signal(false);
  protected readonly copied = signal(false);
  protected async copy(value: string) {
    await navigator.clipboard.writeText(value);
    this.copied.set(true);
  }
  protected readonly detail = toSignal(
    this.route.queryParamMap.pipe(
      map((p) => p.get('detail')),
      distinctUntilChanged(),
      switchMap((id) => {
        this.reveal.set(false);
        this.copied.set(false);
        return id
          ? this.service.get(id).pipe(
              startWith(undefined),
              catchError(() => of(null)),
            )
          : of(null);
      }),
    ),
  );
}
