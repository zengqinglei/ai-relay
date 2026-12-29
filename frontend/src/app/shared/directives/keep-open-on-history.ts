import { Dialog, DialogConfig, DialogRef } from '@angular/cdk/dialog';
import { ComponentType } from '@angular/cdk/portal';
import { Directive, inject, Injectable, TemplateRef } from '@angular/core';
import { BrnDialogService } from '@spartan-ng/brain/dialog';

/** 仍由上级 `Dialog` 打开，只补 `closeOnNavigation: false`：背景 `aria-hidden` 的恢复记录每个实例一份，自己打开会恢复不了。 */
@Injectable()
class HistoryKeptDialog extends Dialog {
  private readonly parent = inject(Dialog, { skipSelf: true });

  override open<R = unknown, D = unknown, C = unknown>(
    content: ComponentType<C> | TemplateRef<C>,
    config?: DialogConfig<D, DialogRef<R, C>>,
  ): DialogRef<R, C> {
    return this.parent.open(content, { ...config, closeOnNavigation: false });
  }
}

/**
 * 挂在可编辑的 `hlm-dialog`、`hlm-sheet` 上：浏览器后退时不立即销毁，等离开守卫确认。
 * CDK 默认在 popstate 时直接销毁浮层，Brain 没有透传这个选项；上游支持后删除本指令。
 * 放行后由 `app-dialog-close` 或地址参数关闭。确认框、只读抽屉不挂，照常随后退关闭。
 */
@Directive({
  selector: '[appKeepOpenOnHistory]',
  providers: [{ provide: Dialog, useClass: HistoryKeptDialog }, BrnDialogService],
})
export class KeepOpenOnHistory {}
