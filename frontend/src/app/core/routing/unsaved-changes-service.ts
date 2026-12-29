import {
  afterNextRender,
  DestroyRef,
  DOCUMENT,
  effect,
  inject,
  Injectable,
  Injector,
  signal,
} from '@angular/core';
import {
  ActivatedRoute,
  ActivatedRouteSnapshot,
  CanDeactivateFn,
  Route,
  Router,
} from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';

import { ConfirmService } from '../feedback/confirm-service';
import { NavigationProgressService } from '../services/navigation-progress-service';

interface Draft {
  /** 登记处所在的路由；不在路由出口里（应用级弹窗）时为空，只参与离开页面的提醒。 */
  readonly route: ActivatedRoute | null;
  readonly dirty: () => boolean;
}

/** 未保存的修改：面板与编辑弹窗各自登记，离开路由、刷新和关闭标签页前据此提醒。 */
@Injectable({ providedIn: 'root' })
export class UnsavedChangesService {
  private readonly drafts = signal<readonly Draft[]>([]);

  constructor() {
    const window = inject(DOCUMENT).defaultView!;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    effect((cleanup) => {
      if (this.drafts().some((draft) => draft.dirty())) {
        window.addEventListener('beforeunload', warn);
        cleanup(() => window.removeEventListener('beforeunload', warn));
      }
    });
  }

  /** 在面板或弹窗内容的注入上下文中登记，销毁时注销。复用路由时 snapshot 会变，离开时才读取。 */
  register(dirty: () => boolean): void {
    const draft: Draft = { route: inject(ActivatedRoute, { optional: true }), dirty };
    this.drafts.update((drafts) => [...drafts, draft]);
    inject(DestroyRef).onDestroy(() =>
      this.drafts.update((drafts) => drafts.filter((item) => item !== draft)),
    );
  }

  hasChanges(snapshot: ActivatedRouteSnapshot): boolean {
    return this.drafts().some((draft) => draft.route?.snapshot === snapshot && draft.dirty());
  }
}

export const unsavedChangesGuard: CanDeactivateFn<unknown> = async (_, route) => {
  const unsavedChanges = inject(UnsavedChangesService);
  if (!unsavedChanges.hasChanges(route)) return true;
  const injector = inject(Injector);
  const progress = inject(NavigationProgressService);
  const confirm = inject(ConfirmService);
  const transloco = inject(TranslocoService);
  // 弹窗登记的是组件输入，渲染后才刷新：保存后同一轮里导航会先读到保存前的值，渲染后再读一次
  await new Promise<void>((resolve) => afterNextRender(() => resolve(), { injector }));
  if (!unsavedChanges.hasChanges(route)) return true;
  // 等用户决定期间不是在加载，不显示导航进度
  const resume = progress.pauseNavigation();
  const decision = confirm.open({
    variant: 'destructive',
    header: transloco.translate('common.unsavedChangesTitle'),
    message: transloco.translate('common.unsavedChanges'),
    confirmText: transloco.translate('common.discardChanges'),
    cancelText: transloco.translate('common.continueEditing'),
  });
  return decision.finally(resume);
};

/**
 * 带编辑弹窗的页面路由展开这一组配置。筛选、分页写在查询参数里，后退可能只改参数而页面不变，
 * Router 默认不跑守卫，所以有未保存修改时让历史导航重跑。自定义条件会整个替换默认条件，路径变化
 * （含父级参数，如切换工作区）时要照旧重跑，否则跳过目标页的权限检查。
 */
export const guardUnsavedDialogs: Pick<Route, 'canDeactivate' | 'runGuardsAndResolvers'> = {
  canDeactivate: [unsavedChangesGuard],
  runGuardsAndResolvers: (from, to) =>
    fullPath(from) !== fullPath(to) ||
    (inject(Router).currentNavigation()?.trigger === 'popstate' &&
      inject(UnsavedChangesService).hasChanges(from)),
};

/** 从根到本路由的路径，不含查询参数。 */
function fullPath(snapshot: ActivatedRouteSnapshot): string {
  return snapshot.pathFromRoot.flatMap((route) => route.url).join('/');
}
