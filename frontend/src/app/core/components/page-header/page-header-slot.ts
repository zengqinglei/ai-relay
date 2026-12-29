import {
  Directive,
  Injectable,
  OnDestroy,
  OnInit,
  TemplateRef,
  ViewContainerRef,
  inject,
  input,
  signal,
} from '@angular/core';

export type PageHeaderSlotName = 'action' | 'status';

/** 由带页签的页面提供：当前面板登记的内容显示在页面标题里。 */
@Injectable()
export class PageHeaderHost {
  readonly action = signal<TemplateRef<unknown> | null>(null);
  readonly status = signal<TemplateRef<unknown> | null>(null);
}

/**
 * 页签里的面板往页面标题放内容：`action` 是标题右侧的主要操作（新建、导出等），`status` 是标题下的一行近况。
 * 所在页面没有提供 {@link PageHeaderHost} 时显示在原处。
 */
@Directive({ selector: '[appPageHeaderSlot]' })
export class PageHeaderSlot implements OnInit, OnDestroy {
  readonly slot = input.required<PageHeaderSlotName>({ alias: 'appPageHeaderSlot' });

  private readonly template = inject<TemplateRef<unknown>>(TemplateRef);
  private readonly view = inject(ViewContainerRef);
  private readonly host = inject(PageHeaderHost, { optional: true });

  ngOnInit(): void {
    if (this.host) this.host[this.slot()].set(this.template);
    else this.view.createEmbeddedView(this.template);
  }

  ngOnDestroy(): void {
    this.host?.[this.slot()].update((current) => (current === this.template ? null : current));
  }
}
