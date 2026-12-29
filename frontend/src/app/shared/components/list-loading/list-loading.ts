import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';

/** 列表区域首次加载的行骨架：占住最终行的位置与高度（可带勾选框，文字一行或标题加次要文字两行）。 */
@Component({
  selector: 'app-list-loading',
  standalone: true,
  // prettier-ignore
  imports: [
    HlmSkeleton,
    TranslocoDirective,
  ],
  templateUrl: './list-loading.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
})
export class ListLoading {
  readonly rows = input(3);
  readonly checkbox = input(false, { transform: booleanAttribute });
  /** 每行文字行数：与最终行一致，只有名称的勾选项用 1。 */
  readonly lines = input<1 | 2>(2);
  protected readonly rowIndexes = computed(() => Array.from({ length: this.rows() }, (_, i) => i));
}
