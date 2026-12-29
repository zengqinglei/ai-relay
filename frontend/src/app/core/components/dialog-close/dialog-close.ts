import { DialogRef } from '@angular/cdk/dialog';
import { hasModifierKey } from '@angular/cdk/keycodes';
import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideX } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { injectHlmA11yLabels } from '@spartan-ng/helm/utils';
import { filter, fromEvent } from 'rxjs';

import { ConfirmService } from '../../feedback/confirm-service';
import { UnsavedChangesService } from '../../routing/unsaved-changes-service';

/**
 * 业务弹窗与抽屉的退出入口；根须静态 disableClose、禁外点并隐藏 Helm 内置关闭按钮。
 * Brain 在 disableClose 时丢弃遮罩点击与 Esc，这里经 CDK `DialogRef` 的 `backdropClick` 与 `keydownEvents` 转给 `requestClose()`。
 * `dirty` 同时登记为未保存的修改，后退、刷新前也会提醒；根上要挂 `appKeepOpenOnHistory`，路由要展开 `guardUnsavedDialogs`。
 */
@Component({
  selector: 'app-dialog-close',
  exportAs: 'appDialogClose',
  // 宿主不生成布局盒：内部按钮仍以 DialogContent 定位，与 Helm 关闭按钮一致，也不额外产生 gap。
  host: { class: 'contents' },
  imports: [HlmButton, NgIcon],
  providers: [provideIcons({ lucideX })],
  template: `
    <button
      hlmBtn
      type="button"
      variant="ghost"
      size="icon-sm"
      class="absolute end-4 top-4"
      [disabled]="busy()"
      (click)="requestClose()"
    >
      <span class="sr-only">{{ a11y.close() }}</span>
      <ng-icon name="lucideX" />
    </button>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DialogClose {
  readonly dirty = input(false);
  readonly busy = input(false);
  /** 要求明确作答的对话框（如确认身份）设为 false，遮罩点击不作为退出。 */
  readonly closeOnBackdrop = input(true);
  readonly dismissed = output<void>();
  protected readonly a11y = injectHlmA11yLabels();
  private readonly confirm = inject(ConfirmService);
  private readonly transloco = inject(TranslocoService);
  private confirming = false;

  constructor() {
    inject(UnsavedChangesService).register(this.dirty);
    // 后退已放行：页面可能没换（只改了查询参数），弹窗不会随页面销毁，在这里关。已确认过，不再走退出闸门。
    const router = inject(Router);
    router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationEnd && router.currentNavigation()?.trigger === 'popstate') {
        this.dismissed.emit();
      }
    });
    // CDK 在弹窗内容的注入器里提供 DialogRef；放在弹窗外（如单测宿主）时没有遮罩可订阅。
    // 有遮罩时点击只落在最上层遮罩上，嵌套弹窗只有最上层收到 backdropClick。
    const dialogRef = inject(DialogRef, { optional: true });
    dialogRef?.backdropClick.pipe(takeUntilDestroyed()).subscribe(() => {
      if (this.closeOnBackdrop()) void this.requestClose();
    });
    // 在遮罩上按下鼠标会让输入框失焦，继续编辑时焦点就回不到原处；阻止默认行为不影响 backdropClick
    const backdrop = dialogRef?.overlayRef.backdropElement;
    if (backdrop) {
      fromEvent(backdrop, 'mousedown')
        .pipe(takeUntilDestroyed())
        .subscribe((event) => event.preventDefault());
    }
    // Esc 同理只交给最上层浮层（CDK 键盘分派器）：弹窗里展开的日期、下拉、Popover 先关，
    // 下一次 Esc 才轮到这里。不要在弹窗内容上另绑 (keydown.escape)，它会先于浮层收到按键。
    dialogRef?.keydownEvents
      .pipe(
        filter((event) => event.key === 'Escape' && !hasModifierKey(event)),
        takeUntilDestroyed(),
      )
      .subscribe((event) => void this.requestClose(event));
  }

  async requestClose(
    event?: Event,
    action: () => void = () => this.dismissed.emit(),
  ): Promise<void> {
    if (
      event?.defaultPrevented ||
      (event instanceof KeyboardEvent && (event.isComposing || event.keyCode === 229))
    )
      return;
    if (this.busy() || this.confirming) return;
    // 同一按键的其他订阅者（Brain 的关闭处理）按 defaultPrevented 跳过。
    event?.preventDefault();
    if (!this.dirty()) {
      action();
      return;
    }
    this.confirming = true;
    // 标记覆盖整个确认阶段，连续 Esc/点击不能叠出多个确认框。
    try {
      const discard = await this.confirm.open({
        header: this.transloco.translate('common.unsavedChangesTitle'),
        message: this.transloco.translate('common.unsavedChanges'),
        confirmText: this.transloco.translate('common.discardChanges'),
        cancelText: this.transloco.translate('common.continueEditing'),
      });
      if (discard && !this.busy()) action();
    } finally {
      this.confirming = false;
    }
  }
}
