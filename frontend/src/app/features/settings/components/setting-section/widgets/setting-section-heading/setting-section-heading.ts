import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';

import { SETTINGS_SECTION_HEADING_LEVEL } from '../../../../../../core/settings/settings-section-heading-level';

/**
 * 设置分组里一节的标题行：左边节名与类别小字（外部登录在这里接生效徽章，投影 `[appSectionStatus]`），
 * 右边是投影进来的测试按钮与一级控件。标题行下一条虚线（面板与分组标题是实线，虚线表示组内的节；比实线淡，
 * 颜色深一档用 `border-input`）；控件高度不撑高标题行之外的布局。
 *
 * 一级控件的可访问名取节名：控件经 `aria-labelledby` 指向 `headingId`。
 */
@Component({
  selector: 'app-setting-section-heading',
  template: `
    <div
      class="border-input flex min-h-11 items-center gap-3 border-b border-dashed pb-2"
      data-testid="setting-section-heading"
    >
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <!-- 标题级别由外壳给出（默认 h4，比面板标题低一级），样式不随级别变 -->
        @if (level() === 3) {
          <h3 class="text-sm leading-snug font-semibold" [id]="headingId()">{{ heading() }}</h3>
        } @else {
          <h4 class="text-sm leading-snug font-semibold" [id]="headingId()">{{ heading() }}</h4>
        }
        @if (category()) {
          <span class="text-muted-foreground text-xs" data-testid="setting-section-category">{{
            category()
          }}</span>
        }
        <ng-content select="[appSectionStatus]" />
      </div>
      <div class="flex shrink-0 items-center gap-3">
        <ng-content />
      </div>
    </div>
  `,
  host: { class: 'block' },
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingSectionHeading {
  protected readonly level = inject(SETTINGS_SECTION_HEADING_LEVEL);
  /** 节名；不叫 `title`，免得静态写法在宿主上留下原生悬停提示。 */
  readonly heading = input.required<string>();
  /** 类别小字，如遥测导出的 OTLP。 */
  readonly category = input('');
  /** 标题元素的 id：一级控件与 `section` 经 `aria-labelledby` 指向它。 */
  readonly headingId = input.required<string>();
}
