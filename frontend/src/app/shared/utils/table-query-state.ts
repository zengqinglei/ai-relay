import { ParamMap, Params } from '@angular/router';
import { PaginationState, SortingState, Updater } from '@tanstack/angular-table';
import { distinctUntilChanged, map, Observable } from 'rxjs';

export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 20;
/** 服务端的偏移是 Int32。 */
const MAX_OFFSET = 2_147_483_647;

export function paginationFromQuery(params: ParamMap): PaginationState {
  const requestedPageSize = readPositiveInteger(params.get('pageSize'), DEFAULT_PAGE_SIZE);
  const pageSize = PAGE_SIZE_OPTIONS.includes(
    requestedPageSize as (typeof PAGE_SIZE_OPTIONS)[number],
  )
    ? requestedPageSize
    : DEFAULT_PAGE_SIZE;
  const pageIndex = readPositiveInteger(params.get('page'), 1) - 1;

  return { pageIndex: pageIndex * pageSize > MAX_OFFSET ? 0 : pageIndex, pageSize };
}

/** 停用或删除让当前页空了、前面还有数据时，返回应退回的末页页码（从 1 起）；否则为 null。 */
export function lastPageWhenEmptied(
  data: { items: readonly unknown[]; totalCount: number },
  { pageIndex, pageSize }: PaginationState,
): number | null {
  return !data.items.length && data.totalCount > 0 && pageIndex * pageSize >= data.totalCount
    ? Math.ceil(data.totalCount / pageSize)
    : null;
}

export function sortingFromQuery(
  params: ParamMap,
  allowedColumns: readonly string[],
  fallback: SortingState,
): SortingState {
  const id = params.get('sort');
  if (!id || !allowedColumns.includes(id)) {
    return fallback;
  }

  return [{ id, desc: params.get('direction') === 'desc' }];
}

export function tableStateToQuery(pagination: PaginationState, sorting: SortingState): Params {
  const activeSort = sorting[0];
  return {
    page: pagination.pageIndex + 1,
    pageSize: pagination.pageSize,
    sort: activeSort?.id ?? null,
    direction: activeSort ? (activeSort.desc ? 'desc' : 'asc') : null,
  };
}

export function toApiSorting(sorting: SortingState): string | undefined {
  return sorting.length
    ? sorting.map((item) => `${item.id} ${item.desc ? 'desc' : 'asc'}`).join(', ')
    : undefined;
}

export function resolveTableUpdater<T>(updater: Updater<T>, current: T): T {
  return updater instanceof Function ? updater(current) : updater;
}

function readPositiveInteger(value: string | null, fallback: number): number {
  return /^0*[1-9]\d*$/.test(value ?? '') ? Number(value) : fallback;
}

/** 搜索是否与当前 URL 一致；空白与缺省值都表示不筛选。 */
export function keywordMatchesQuery(keyword: string, params: ParamMap): boolean {
  return (keyword.trim() || null) === (params.get('keyword')?.trim() || null);
}

/** 列表请求条件：只在请求 DTO 变化时发出，抽屉等无关参数不重查。 */
export function listRequests<T>(
  params: Observable<ParamMap>,
  toInput: (params: ParamMap) => T,
): Observable<T> {
  return params.pipe(
    map(toInput),
    distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
  );
}
