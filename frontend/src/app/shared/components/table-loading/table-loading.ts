import {
  ChangeDetectionStrategy,
  Component,
  computed,
  Directive,
  inject,
  input,
  TemplateRef,
  viewChild,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { HlmSkeleton } from '@spartan-ng/helm/skeleton';
import { HlmTableImports } from '@spartan-ng/helm/table';

/** 保留数据行的加载容器；骨架模板由调用方插入原 tbody，保持合法表格结构。 */
@Component({
  selector: 'app-table-loading',
  exportAs: 'appTableLoading',
  // prettier-ignore
  imports: [
    HlmSkeleton,
    ...HlmTableImports,
    TranslocoDirective,
  ],
  /*
   * 由两档输入派生唯一的实际行高 --table-row-height：宽屏取常规行高，窄屏取紧凑行高，粗指针再取 61px 下限
   * （44px 行内按钮加两侧 8px 内边距与 1px 行边框）。粗指针规则在窄屏规则之后生成，同时成立时取下限。
   * 骨架行与空态、失败占位（--table-placeholder-height）都从它取高度，状态切换时表体等高。
   */
  host: {
    class:
      'block [--table-row-height:var(--table-wide-row-height)] max-sm:[--table-row-height:var(--table-compact-row-height)] pointer-coarse:[--table-row-height:max(var(--table-wide-row-height),var(--table-compact-row-height),calc(var(--spacing)*15+1px))]',
    '[style.--table-wide-row-height.px]': 'rowHeight()',
    '[style.--table-compact-row-height.px]': 'compactRowHeight() ?? rowHeight()',
    '[style.--table-placeholder-height]': 'placeholderHeight',
  },
  templateUrl: './table-loading.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TableLoading {
  readonly loading = input(false);
  readonly hasRows = input(false);
  readonly columns = input.required<number>();
  /** 与各表真实行等高；五行足以表达列表形态，不占满整个视口。 */
  readonly rowHeight = input.required<number>();
  /** 窄屏可折行的表格可指定两行正文高度；未指定时沿用常规行高。 */
  readonly compactRowHeight = input<number>();
  readonly initialLoading = computed(() => this.loading() && !this.hasRows());
  readonly reloading = computed(() => this.loading() && this.hasRows());
  readonly skeleton = viewChild<TemplateRef<unknown>>('skeleton');
  protected readonly skeletonRows = [0, 1, 2, 3, 4];
  protected readonly placeholderHeight = `calc(var(--table-row-height) * ${this.skeletonRows.length})`;
  protected readonly skeletonColumns = computed(() => Array.from({ length: this.columns() }));
}

/** 重新加载仅淡化原行；保留交互与焦点，switchMap 负责取消已过时的请求。 */
@Directive({
  selector: 'tbody[appTableLoadingBody]',
  host: {
    '[class.opacity-50]': 'state.reloading()',
  },
})
export class TableLoadingBody {
  protected readonly state = inject(TableLoading);
}
