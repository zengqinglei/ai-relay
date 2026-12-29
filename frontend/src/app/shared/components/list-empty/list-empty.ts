import {
  booleanAttribute,
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideCircleAlert, lucideSearchX } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import {
  HlmEmpty,
  HlmEmptyContent,
  HlmEmptyDescription,
  HlmEmptyHeader,
  HlmEmptyMedia,
  HlmEmptyTitle,
} from '@spartan-ng/helm/empty';

/**
 * 列表的暂无数据、筛选无匹配与首次加载失败三态：宿主即 Spartan Empty，填满父容器并居中。
 * 优先级为失败 > 筛选无匹配 > 暂无；默认内容投影进暂无态，放领域动作。容器高度由调用方给定。
 */
@Component({
  selector: 'app-list-empty',
  // prettier-ignore
  imports: [
    NgIcon,
    HlmButton,
    HlmEmptyContent,
    HlmEmptyDescription,
    HlmEmptyHeader,
    HlmEmptyMedia,
    HlmEmptyTitle,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideCircleAlert, lucideSearchX })],
  hostDirectives: [HlmEmpty],
  host: { class: 'h-full p-6' },
  templateUrl: './list-empty.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ListEmpty {
  /** 暂无态的领域图标，由调用方登记。 */
  readonly icon = input.required<string>();
  readonly title = input.required<string>();
  readonly description = input<string>();
  readonly filtered = input(false, { transform: booleanAttribute });
  /** 只有布尔失败标志的调用方用它；有失败原因时传 `error` 即可。 */
  readonly failed = input(false, { transform: booleanAttribute });
  readonly error = input<string | null>();
  /** 重试按钮的文案，默认「重试」。 */
  readonly retryLabel = input<string>();
  readonly retry = output<void>();
  readonly clearFilters = output<void>();
  /** 列表只看部分状态而搜不到时给出，如「在全部用户中查找」；不传则筛选无匹配态没有这个按钮。 */
  readonly searchAllLabel = input<string>();
  readonly searchAll = output<void>();
  protected readonly state = computed(() =>
    this.failed() || this.error() ? 'failed' : this.filtered() ? 'filtered' : 'empty',
  );
}
