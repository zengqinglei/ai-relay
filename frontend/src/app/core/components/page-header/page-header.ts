import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { NgIcon } from '@ng-icons/core';

import { LayoutService } from '../../services/layout-service';
import { PageHeaderHost } from './page-header-slot';

/**
 * 页面标题：菜单图标、页名、一行近况与最多一个主要操作。页名与页头、浏览器标签页同源（`LayoutService.title`）。
 * 近况用 `[pageStatus]`，只写随时会变、影响下一步的事，没有就不放，不写固定说明；主要操作直接放进内容。
 * 页签里的面板用 `*appPageHeaderSlot` 放这两样。图标由使用方用 `provideIcons` 提供。
 */
@Component({
  selector: 'app-page-header',
  imports: [NgIcon, NgTemplateOutlet],
  host: { class: 'flex min-w-0 items-center gap-4' },
  templateUrl: './page-header.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PageHeader {
  readonly icon = input.required<string>();

  protected readonly title = inject(LayoutService).title;
  protected readonly host = inject(PageHeaderHost, { optional: true });
}
