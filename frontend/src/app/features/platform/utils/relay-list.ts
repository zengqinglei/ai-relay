import { computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, Params, ParamMap } from '@angular/router';
import { PaginationState } from '@tanstack/angular-table';
import {
  Observable,
  Subject,
  combineLatest,
  catchError,
  EMPTY,
  finalize,
  defer,
  startWith,
  switchMap,
} from 'rxjs';

import { applicationErrorMessage } from '../../../core/errors/application-http-error';
import { PagedResultDto } from '../../../shared/dtos/paged-result.dto';
import {
  listRequests,
  paginationFromQuery,
  tableStateToQuery,
  lastPageWhenEmptied,
} from '../../../shared/utils/table-query-state';

/** 业务列表共享 URL 分页、重试和取消旧请求。详情和筛选条件由各页面决定。 */
export function injectRelayList<T, Q extends object>(
  filters: (params: ParamMap) => Q,
  load: (query: Q & { limit: number; offset: number }) => Observable<PagedResultDto<T>>,
) {
  const route = inject(ActivatedRoute);
  const router = inject(Router);
  const params = toSignal(route.queryParamMap, { initialValue: route.snapshot.queryParamMap });
  const pagination = computed(() => paginationFromQuery(params()));
  const refresh = new Subject<void>();
  const rows = signal<T[]>([]);
  const total = signal(0);
  const error = signal<string | null>(null);
  const loading = signal(true);
  const navigate = (queryParams: Params) => {
    void router.navigate([], { relativeTo: route, queryParams, queryParamsHandling: 'merge' });
  };
  combineLatest([
    listRequests(route.queryParamMap, (p) => {
      const { pageIndex, pageSize } = paginationFromQuery(p);
      return { ...filters(p), offset: pageIndex * pageSize, limit: pageSize };
    }),
    refresh.pipe(startWith(undefined)),
  ])
    .pipe(
      switchMap(([query]) =>
        defer(() => {
          loading.set(true);
          return load(query).pipe(
            catchError((reason: unknown) => {
              rows.set([]);
              total.set(0);
              error.set(applicationErrorMessage(reason));
              return EMPTY;
            }),
            finalize(() => loading.set(false)),
          );
        }),
      ),
      takeUntilDestroyed(),
    )
    .subscribe((result) => {
      const last = lastPageWhenEmptied(result, pagination());
      if (last) {
        navigate({ page: last });
        return;
      }
      rows.set(result.items);
      total.set(result.totalCount);
      error.set(null);
    });
  return {
    rows,
    total,
    error,
    loading,
    params,
    pagination,
    refresh,
    navigate,
    paginate: (state: PaginationState) => navigate(tableStateToQuery(state, [])),
  };
}
