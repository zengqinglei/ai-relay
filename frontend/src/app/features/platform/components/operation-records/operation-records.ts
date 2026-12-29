import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  signal,
} from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, ParamMap, Params, Router } from '@angular/router';
import {
  TranslocoDirective,
  TranslocoService,
  translateObjectSignal,
  translateSignal,
} from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideDatabase, lucideDownload, lucideRefreshCw, lucideSearch } from '@ng-icons/lucide';
import { toast } from '@spartan-ng/brain/sonner';
import { HlmButton } from '@spartan-ng/helm/button';
// 只引入范围选择器与其输入框形态（官方称 Input Picker），imports 面更干净；输入框自带清空与
// 日历按钮及图标，本页不必登记 lucideCalendar / lucideX。这不减小包体：date-picker 的 index.ts
// 无条件 `export *`，同胞组件仍会进共享 chunk。
import { HlmDateRangeInput, HlmDateRangePicker } from '@spartan-ng/helm/date-picker';
import {
  HlmInputGroup,
  HlmInputGroupInput,
  HlmInputGroupAddon,
} from '@spartan-ng/helm/input-group';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
// 刷新按钮上的 hlmTooltip 指令要在作用域内，否则只是无效属性。
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';
import { PaginationState } from '@tanstack/angular-table';
import { combineLatest, defer, EMPTY, Subject } from 'rxjs';
import { catchError, debounceTime, finalize, startWith, switchMap } from 'rxjs/operators';

import { PageHeader } from '../../../../core/components/page-header/page-header';
import { applicationErrorMessage } from '../../../../core/errors/application-http-error';
import { textAt } from '../../../../core/i18n/translation-text';
import { AccountPreferencesService } from '../../../../core/services/account-preferences-service';
import { AuthorizationService } from '../../../../core/services/authorization-service';
import { LayoutService } from '../../../../core/services/layout-service';
import {
  FacetedFilter,
  type FacetedFilterOption,
} from '../../../../shared/components/faceted-filter/faceted-filter';
import { ListFilterReset } from '../../../../shared/components/list-filter-reset/list-filter-reset';
import { StatusSegmentFilter } from '../../../../shared/components/status-segment-filter/status-segment-filter';
import { PERMISSIONS } from '../../../../shared/constants/permission.constants';
import { ToolbarFit } from '../../../../shared/directives/toolbar-fit';
import {
  dateRangeFormatter,
  dateRangeFromQuery,
  dateRangeParser,
  dateRangeToQuery,
} from '../../../../shared/utils/date-range-query';
import { saveBlob } from '../../../../shared/utils/download-file';
import {
  keywordMatchesQuery,
  listRequests,
  paginationFromQuery,
  tableStateToQuery,
} from '../../../../shared/utils/table-query-state';
import {
  ExportOperationRecordsInputDto,
  GetOperationRecordsInputDto,
  OperationRecordFilterOptionsDto,
  OperationRecordOutcome,
  OperationRecordOutputDto,
} from '../../dtos/operation-record.dto';
import { OperationRecordService } from '../../services/operation-record-service';
import { OperationRecordTable } from './widgets/operation-record-table/operation-record-table';

/** 结果的候选值，即后端查询串接受的 camelCase 名称。 */
const OUTCOME_VALUES: readonly OperationRecordOutcome[] = ['succeeded', 'failed'];

/** URL 里的结果按候选解析，其余值按「全部」处理：分段、列表、导出与筛选激活判断共用。 */
function outcomeFromParams(params: ParamMap): OperationRecordOutcome | null {
  const value = params.get('outcome') as OperationRecordOutcome | null;
  return value && OUTCOME_VALUES.includes(value) ? value : null;
}

/**
 * 操作记录页。审计表只读，不提供新建、编辑与删除；后端契约不含排序，固定按时间倒序，
 * 因此也不提供排序入口。
 */
@Component({
  selector: 'app-operation-records',
  imports: [
    HlmSkeleton,
    HlmSpinner,
    NgIcon,
    HlmButton,
    PageHeader,
    ToolbarFit,
    ListFilterReset,
    HlmInputGroup,
    HlmInputGroupInput,
    HlmInputGroupAddon,
    HlmDateRangePicker,
    HlmDateRangeInput,
    FacetedFilter,
    StatusSegmentFilter,
    ...HlmTooltipImports,
    TranslocoDirective,
    OperationRecordTable,
  ],
  providers: [
    // 图标漏登记不报错，只是不渲染。
    provideIcons({
      lucideDatabase,
      lucideDownload,
      lucideRefreshCw,
      lucideSearch,
    }),
  ],
  templateUrl: './operation-records.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OperationRecords {
  private readonly service = inject(OperationRecordService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly layoutService = inject(LayoutService);
  private readonly authorizationService = inject(AuthorizationService);
  private readonly transloco = inject(TranslocoService);

  private readonly searchSubject = new Subject<string>();
  private readonly refreshRequests = new Subject<void>();
  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });

  records = signal<OperationRecordOutputDto[]>([]);
  totalRecords = signal(0);
  loading = signal(false);
  /** 列表加载失败且没有旧行可保留时的原因：有值时表格显示错误态与重试，不显示"暂无数据"。 */
  loadError = signal<string | null>(null);

  /** 导出进行中：按钮置灰，避免连点发起多次下载。 */
  readonly exporting = signal(false);

  /** 按导出权限而非查看权限裁剪导出按钮；服务端对 `/export` 独立校验同一权限。 */
  readonly canExport = computed(() =>
    this.authorizationService.has(PERMISSIONS.operationRecords.export),
  );

  // 列表状态全部来源于 URL 查询参数，刷新、前进后退与分享均可复原。
  readonly pagination = computed(() => paginationFromQuery(this.queryParams()));

  // 搜索框即时值：随 URL 回填，输入时乐观更新，防抖后写回 URL。
  readonly searchQuery = signal(this.route.snapshot.queryParamMap.get('keyword') ?? '');

  // 筛选与列表显示同按展示时区解释时间。
  private readonly displayTimeZone = inject(AccountPreferencesService).timeZone;
  private readonly displayLocale = inject(AccountPreferencesService).displayLocale;

  /** 选中的时间范围，从 URL 回填；起止缺一端即视为未筛选。 */
  readonly selectedRange = computed<[Date, Date] | undefined>(() =>
    dateRangeFromQuery(
      this.queryParams().get('startTime'),
      this.queryParams().get('endTime'),
      this.displayTimeZone(),
    ),
  );

  /** 服务端下发的筛选项：类别与动作码都不在前端硬编码。 */
  readonly filterOptions = signal<OperationRecordFilterOptionsDto>({ categories: [], actions: [] });

  /** 当前选中的类别与动作，空串表示不筛；结果为 null 表示全部。 */
  readonly selectedCategory = computed(() => this.queryParams().get('category') ?? '');
  readonly selectedAction = computed(() => this.queryParams().get('action') ?? '');
  readonly selectedOutcome = computed(() => outcomeFromParams(this.queryParams()));

  /** 动作候选随选中的类别裁剪，免得选出相交为空的矛盾条件。 */
  readonly actionOptions = computed(() => {
    const category = this.selectedCategory();
    const all = this.filterOptions().actions;
    return category ? all.filter((option) => option.category === category) : all;
  });

  /**
   * 是否处于筛选态，用于区分「暂无数据」与「无匹配结果」。时间区间、类别、动作、结果
   * 任一生效都算，否则一段没有记录的时间会显示成"暂无操作记录"。
   */
  readonly hasActiveFilters = computed(
    () =>
      this.searchQuery().trim().length > 0 ||
      this.selectedRange() !== undefined ||
      this.selectedCategory() !== '' ||
      this.selectedAction() !== '' ||
      this.selectedOutcome() !== null,
  );

  /** 类别、动作、结果的词条整段取成对象：词条到达与语言切换时，读它们的下拉项随之重算。 */
  private readonly categoryTexts = translateObjectSignal(
    'operationRecords.categories',
    {},
    { scope: 'operationRecords' },
  );
  private readonly actionTexts = translateObjectSignal(
    'operationRecords.actions',
    {},
    { scope: 'operationRecords' },
  );
  private readonly outcomeTexts = translateObjectSignal(
    'operationRecords.outcome',
    {},
    { scope: 'operationRecords' },
  );

  /** 类别的展示名；没有词条就退回原始类别标识。 */
  private categoryText(category: string): string {
    return textAt(this.categoryTexts(), category) ?? category;
  }

  /**
   * 动作的展示名：复用列表的句子模板，没有则退回裸码。筛选项没有具体目标，目标的位置写「…」；
   * 整段取成对象时 Transloco 不代入参数，占位符原样保留，在这里替换。
   */
  private actionText(code: string): string {
    return textAt(this.actionTexts(), code)?.replace('{{target}}', '…') ?? code;
  }

  private outcomeText(outcome: OperationRecordOutcome): string {
    return textAt(this.outcomeTexts(), outcome) ?? '';
  }

  /** 类别与动作交给 `app-faceted-filter`：会随业务增长，需要它自带的搜索；结果用分段。 */
  readonly categoryFilterOptions = computed<FacetedFilterOption[]>(() => {
    return this.filterOptions().categories.map((category) => ({
      value: category,
      label: this.categoryText(category),
    }));
  });

  readonly actionFilterOptions = computed<FacetedFilterOption[]>(() => {
    return this.actionOptions().map((option) => ({
      value: option.code,
      label: this.actionText(option.code),
    }));
  });

  readonly outcomeOptions = computed(() =>
    OUTCOME_VALUES.map((outcome) => ({ value: outcome, label: this.outcomeText(outcome) })),
  );

  readonly filtersLoading = signal(false);
  readonly filtersError = signal<string | null>(null);
  loadFilterOptions(): void {
    if (this.filtersLoading()) return;
    this.filtersLoading.set(true);
    this.filtersError.set(null);
    this.service
      .getFilterOptions()
      .pipe(
        finalize(() => this.filtersLoading.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (options) => this.filterOptions.set(options),
        error: (error) => this.filtersError.set(applicationErrorMessage(error)),
      });
  }

  constructor() {
    this.searchSubject
      .pipe(debounceTime(300), takeUntilDestroyed(this.destroyRef))
      .subscribe((keyword) => {
        if (!keywordMatchesQuery(keyword, this.route.snapshot.queryParamMap)) {
          this.updateQuery({ keyword: keyword.trim() || null, page: 1 }, true);
        }
      });

    // 搜索框即时值随 URL 回填（前进后退、分享链接）。
    effect(() => this.searchQuery.set(this.queryParams().get('keyword') ?? ''));

    // 筛选项加载一次：动作定义是启动期事实。
    this.loadFilterOptions();

    // URL 变化或显式刷新时重新拉取列表；失败一律清空行与总数，显示失败与重试。
    combineLatest([
      listRequests(this.route.queryParamMap, (params) => this.queryFromParams(params)),
      this.refreshRequests.pipe(startWith(undefined)),
    ])
      .pipe(
        // loading 在 switchMap 内置位：switchMap 先取消旧请求（其 finalize 置 false）再订阅新请求。
        switchMap(([input]) =>
          defer(() => {
            this.loading.set(true);
            return this.service.getOperationRecords(input).pipe(
              catchError((error: unknown) => {
                this.records.set([]);
                this.totalRecords.set(0);
                this.loadError.set(applicationErrorMessage(error));
                return EMPTY;
              }),
              finalize(() => this.loading.set(false)),
            );
          }),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((data) => {
        this.loadError.set(null);
        this.records.set(data.items);
        this.totalRecords.set(data.totalCount);
      });

    // 失败原因由后端按请求语言渲染，切换语言后要重取当前页。langChanges$ 订阅时先发出当前语言，
    // 比对上次的语言以免进页面白发一次请求。
    let seenLang = this.transloco.getActiveLang();
    this.transloco.langChanges$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((lang) => {
      if (lang === seenLang) {
        return;
      }

      seenLang = lang;
      this.refreshRequests.next();
    });

    const title = translateSignal('operationRecords.page.title', {}, { scope: 'operationRecords' });
    const hostTitle = translateSignal('layout.sidebar.platformOperationRecords');
    effect(() =>
      this.layoutService.title.set(this.layoutService.isHostScope() ? hostTitle() : title()),
    );
  }

  /** 空态「清除筛选」：一次导航清空筛选与搜索并回到第一页，保留排序与每页条数；待写回的搜索一并作废。 */
  clearFilters(): void {
    this.searchQuery.set('');
    this.searchSubject.next('');
    this.updateQuery({
      keyword: null,
      startTime: null,
      endTime: null,
      category: null,
      action: null,
      outcome: null,
      page: 1,
    });
  }

  onSearchQueryChange(value: string) {
    this.searchQuery.set(value);
    this.searchSubject.next(value);
  }

  /**
   * 三个筛选回调都先比对当前值再写 URL：写回 URL 会触发重新拉取，值未变时跳过可省一次请求，
   * 也避免浏览器历史堆出相同条目。
   */
  onCategoryChange(value: string | boolean | null): void {
    const next = value == null ? '' : String(value);
    if (next === this.selectedCategory()) {
      return;
    }
    // 换类别时清掉动作，否则两个条件可能相交为空。
    this.updateQuery({ category: next || null, action: null, page: 1 });
  }

  onActionChange(value: string | boolean | null): void {
    const next = value == null ? '' : String(value);
    if (next === this.selectedAction()) {
      return;
    }
    this.updateQuery({ action: next || null, page: 1 });
  }

  /** 分段不可取消选中、重按已选项不发出；「全部」删去该参数。 */
  onOutcomeChange(value: string | null): void {
    this.updateQuery({ outcome: value, page: 1 });
  }

  onPaginationChange(pagination: PaginationState) {
    // 本页无排序：传空排序状态，让分页参数与其他列表页保持同一套 URL 约定。
    this.updateQuery(tableStateToQuery(pagination, []));
  }

  /** 区间文案与手输解析：写法与时间列同源，两态共用；写成 `computed` 以便切换语言时换新函数。 */
  readonly formatRange = computed(() => dateRangeFormatter(this.displayLocale()));

  readonly parseRangeInput = computed(() => dateRangeParser(this.displayLocale()));

  /** 时间范围按展示时区取整天再换算成 UTC 写回 URL。 */
  onRangeChange(range: [Date, Date] | null): void {
    this.updateQuery({ ...dateRangeToQuery(range, this.displayTimeZone()), page: 1 });
  }

  reloadList() {
    this.refreshRequests.next();
  }

  /** 导出当前筛选条件下的前 N 条（后端 10000 封顶），筛选参数与列表共用 {@link filtersFromParams}。 */
  onExport(): void {
    if (this.exporting()) {
      return;
    }

    this.exporting.set(true);
    this.service
      .exportOperationRecords(this.filtersFromParams(this.queryParams()))
      .pipe(
        finalize(() => this.exporting.set(false)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        // 文件名在客户端生成：`responseType: 'blob'` 读不到 `Content-Disposition`，形状与服务端一致。
        next: (blob) =>
          saveBlob(
            blob,
            `operation-records-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}.csv`,
          ),
        error: (error: unknown) => this.showExportError(error),
      });
  }

  /** 不含分页的筛选条件，列表查询与导出共用，避免导出内容与屏幕筛选结果漂移。 */
  private filtersFromParams(params: ParamMap): Omit<ExportOperationRecordsInputDto, 'limit'> {
    return {
      keyword: params.get('keyword') || undefined,
      // URL 里存的已是 UTC ISO 串，直接透传；换算只在写入 URL 时做一次。
      startTime: params.get('startTime') || undefined,
      endTime: params.get('endTime') || undefined,
      // 服务端接收数组，界面一次只筛一个，包成单元素数组。
      categories: params.get('category') ? [params.get('category')!] : undefined,
      actions: params.get('action') ? [params.get('action')!] : undefined,
      outcome: outcomeFromParams(params) ?? undefined,
    };
  }

  private queryFromParams(params: ParamMap): GetOperationRecordsInputDto {
    const pagination = paginationFromQuery(params);
    return {
      offset: pagination.pageIndex * pagination.pageSize,
      limit: pagination.pageSize,
      ...this.filtersFromParams(params),
    };
  }

  private updateQuery(queryParams: Params, replaceUrl = false): void {
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl,
    });
  }

  private showExportError(error: unknown): void {
    toast.error(this.transloco.translate('operationRecords.filter.exportFailed'), {
      description: applicationErrorMessage(error),
    });
  }
}
