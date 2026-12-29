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
import {
  translateObjectSignal,
  TranslocoDirective,
  translateSignal,
  TranslocoService,
} from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import {
  lucideLayers,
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
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { ColumnDef } from '@tanstack/angular-table';
import { of, catchError, map } from 'rxjs';

import { PageHeader } from '../../../../core/components/page-header/page-header';
import { RelayTable } from '../../../../core/components/relay-table/relay-table';
import { ConfirmService } from '../../../../core/feedback/confirm-service';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import { ProviderGroupService } from '../../../../core/services/relay-service';
import { FacetedFilter } from '../../../../shared/components/faceted-filter/faceted-filter';
import { ListFilterReset } from '../../../../shared/components/list-filter-reset/list-filter-reset';
import { ReadonlyListPopover } from '../../../../shared/components/readonly-list-popover/readonly-list-popover';
import { StatusSegmentFilter } from '../../../../shared/components/status-segment-filter/status-segment-filter';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { ColumnValue } from '../../../../shared/directives/column-value';
import { ToolbarFit } from '../../../../shared/directives/toolbar-fit';
import { providers } from '../../../../shared/dtos/account-token.dto';
import { ProviderGroupOutputDto } from '../../../../shared/dtos/provider-group.dto';
import { AppDate } from '../../../../shared/pipes/app-date-pipe';
import { AppNumber } from '../../../../shared/pipes/app-number-pipe';
import { columnType } from '../../../../shared/utils/table-column-meta';
import { AppTableFeatures } from '../../../../shared/utils/table-features';
import { smViewportSignal } from '../../../../shared/utils/table-viewport';
import { UserManagementService } from '../../services/user-management-service';
import { injectRelayList } from '../../utils/relay-list';
import { GroupEditor } from './widgets/groups-editor/groups-editor';

@Component({
  selector: 'app-groups',
  imports: [
    ReadonlyListPopover,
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
    FacetedFilter,
    ...HlmDropdownMenuImports,
    GroupEditor,
  ],
  providers: [
    provideIcons({
      lucideLayers,
      lucideRefreshCw,
      lucideEye,
      lucidePlus,
      lucideEllipsis,
      lucidePencil,
    }),
  ],
  templateUrl: './groups.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Groups {
  private readonly service = inject(ProviderGroupService);
  protected protocols(row: ProviderGroupOutputDto) {
    return row.supportedRouteProfiles.map((id) => ({ id, label: this.enumNames()[id] ?? id }));
  }
  protected readonly enumNames = translateObjectSignal('relay.labels');
  private readonly route = inject(ActivatedRoute);
  private readonly layout = inject(LayoutService);
  protected readonly mine = this.route.snapshot.data['mine'] === true;
  protected readonly preferences = inject(AccountPreferencesService);
  protected readonly locale = this.preferences.displayLocale;
  protected readonly zone = this.preferences.timeZone;
  protected readonly list = injectRelayList(
    (p) => {
      const keyword = p.get('keyword')?.trim();
      const provider = providers.find((v) => v === p.get('provider'));
      const flag = p.get('isPublic');
      return {
        ...(keyword ? { keyword } : {}),
        ...(provider ? { provider } : {}),
        ...(flag === 'true' || flag === 'false' ? { isPublic: flag === 'true' } : {}),
        ...(p.get('assignedUserId') ? { assignedUserId: p.get('assignedUserId')! } : {}),
      };
    },
    (query) => this.service.list(query),
  );
  protected readonly params = this.list.params;
  private readonly filters = ['keyword', 'provider', 'assignedUserId', 'isPublic'];
  protected readonly filtered = computed(() => this.filters.some((key) => this.params().has(key)));
  protected reset() {
    this.list.navigate({ ...Object.fromEntries(this.filters.map((k) => [k, null])), page: 1 });
  }
  protected readonly labels: Record<string, string> = {
    name: 'groups.name',
    scope: 'groups.scope',
    accountCount: 'groups.accountCount',
    multiplier: 'groups.multiplier',
    routes: 'groups.routes',
    created: 'groups.created',
  };
  protected readonly columns: ColumnDef<AppTableFeatures, ProviderGroupOutputDto>[] = [
    { id: 'name', ...columnType('title', { priority: 'secondary', detail: true }) },
    { id: 'scope', ...columnType('status', { priority: 'primary', detail: true }) },
    { id: 'accountCount', ...columnType('count', { priority: 'secondary', detail: true }) },
    { id: 'multiplier', ...columnType('metric', { priority: 'secondary', detail: true }) },
    { id: 'routes', ...columnType('text', { priority: 'tertiary', detail: true }) },
    { id: 'created', ...columnType('datetime', { priority: 'tertiary', detail: true }) },
    { id: 'actions', ...columnType('actions', { slots: 2 }) },
  ];
  constructor() {
    const title = translateSignal('groups.title', {}, { scope: 'groups' });
    effect(() => this.layout.title.set(title()));
  }
  protected readonly providers = computed(() =>
    providers.map((value) => ({ value, label: this.enumNames()[value] ?? '' })),
  );
  private readonly auth = inject(AuthorizationService);
  private readonly confirm = inject(ConfirmService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly t = inject(TranslocoService);
  protected readonly canCreate = computed(() => this.auth.has(PERMISSIONS.groups.create));
  protected readonly canUpdate = computed(() => this.auth.has(PERMISSIONS.groups.update));
  protected readonly canDelete = computed(() => this.auth.has(PERMISSIONS.groups.delete));
  protected readonly desktop = smViewportSignal();
  protected readonly editing = signal<ProviderGroupOutputDto | null | undefined>(undefined);
  protected async change(row: ProviderGroupOutputDto, action: 'delete') {
    const header = this.t.translate(`groups.${action}`);
    if (
      await this.confirm.open({
        owner: this.destroyRef,
        variant: 'destructive',
        header,
        message: this.t.translate('groups.confirm', { name: row.name, action: header }),
        action: () => this.service.remove(row.id),
      })
    )
      this.list.refresh.next();
  }
  protected readonly users = toSignal(
    inject(UserManagementService)
      .getUsers({ offset: 0, limit: 100 })
      .pipe(
        map((r) => r.items.map((u) => ({ label: u.displayName || u.username, value: u.id }))),
        catchError(() => of([])),
      ),
    { initialValue: [] },
  );
}
