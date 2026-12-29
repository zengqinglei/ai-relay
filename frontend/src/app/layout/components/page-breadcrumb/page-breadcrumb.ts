import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { HlmBreadcrumbImports } from '@spartan-ng/helm/breadcrumb';
import { HlmDropdownMenuImports } from '@spartan-ng/helm/dropdown-menu';
import { HlmTooltipImports } from '@spartan-ng/helm/tooltip';

import { LayoutService } from '../../../core/services/layout-service';
import { TruncatedTooltip } from '../../../shared/directives/truncated-tooltip';

/**
 * 页面面包屑：「首页 > 上级… > 当前页」，上级取 `LayoutService.trail`，当前页取 `LayoutService.title`。
 * 上级有两级及以上时只留最近一级，更远的收进省略号下拉（Spartan breadcrumb 的折叠用法）；
 * 按自身宽度收起：窄时只留最近一级上级与当前页，再窄只留当前页；放不下时截断，悬停或聚焦给全文。侧栏布局放在页头，顶栏布局在有上级时放在正文上方。
 */
@Component({
  selector: 'app-page-breadcrumb',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // prettier-ignore
  imports: [
    RouterLink,
    ...HlmBreadcrumbImports,
    ...HlmDropdownMenuImports,
    ...HlmTooltipImports,
    TruncatedTooltip,
    TranslocoDirective,
  ],
  // 尺寸容器：显示几项按自己的宽度。宽度由使用处给（页头里 flex-1，正文上方 w-full）；不在这里设 flex-1，
  // 否则放进纵向 flex 列（工作台布局）时会和正文平分高度
  host: { class: '@container/breadcrumb flex min-w-0' },
  templateUrl: './page-breadcrumb.html',
})
export class PageBreadcrumb {
  protected readonly layoutService = inject(LayoutService);

  /** 最近一级上级，作为返回入口，面包屑窄到只够放当前页时才收起。 */
  protected readonly parent = computed(() => this.layoutService.trail().at(-1));
  /** 收进省略号下拉的更远上级。 */
  protected readonly collapsed = computed(() => this.layoutService.trail().slice(0, -1));
  scopeLink(link: string | readonly string[]): string | readonly string[] {
    if (typeof link === 'string') return this.layoutService.scopePath(link);
    return link.length ? [this.layoutService.scopePath(link[0]), ...link.slice(1)] : link;
  }
}
