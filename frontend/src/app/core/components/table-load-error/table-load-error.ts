import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';

import { ListEmpty } from '../../../shared/components/list-empty/list-empty';
import { FullPageNavigationService } from '../../routing/full-page-navigation-service';

/**
 * 表格 `@defer` 块的 `@error` 内容：代码分块加载失败，多半是发版后旧分块被替换。
 * 浏览器在同一文档里缓存失败的动态导入，原地重试拿不到新分块，只能刷新页面。
 */
@Component({
  selector: 'app-table-load-error',
  // prettier-ignore
  imports: [
    ListEmpty,
    TranslocoDirective,
  ],
  host: { class: 'block h-(--table-placeholder-height)' },
  templateUrl: './table-load-error.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TableLoadError {
  protected readonly fullPage = inject(FullPageNavigationService);
}
