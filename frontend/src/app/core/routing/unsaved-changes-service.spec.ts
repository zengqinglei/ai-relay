import { Location } from '@angular/common';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { userEvent } from 'vitest/browser';

import { KeepOpenOnHistory } from '../../shared/directives/keep-open-on-history';
import { DialogClose } from '../components/dialog-close/dialog-close';
import { ConfirmService } from '../feedback/confirm-service';
import { provideTranslocoTesting } from '../i18n/transloco.testing';
import { provideAppRouter } from './router-config';
import { guardUnsavedDialogs } from './unsaved-changes-service';

/** 列表页：筛选写在查询参数里，编辑弹窗按标准接法。 */
@Component({
  imports: [...HlmDialogImports, DialogClose, KeepOpenOnHistory],
  template: `
    <hlm-dialog
      appKeepOpenOnHistory
      disableClose
      [closeOnOutsidePointerEvents]="false"
      [state]="open() ? 'open' : 'closed'"
      (stateChanged)="open.set($event === 'open')"
    >
      <hlm-dialog-content *hlmDialogPortal [showCloseButton]="false">
        <h2 hlmDialogTitle>Edit</h2>
        <input data-testid="draft" (input)="dirty.set(true)" />
        <app-dialog-close [dirty]="dirty()" (dismissed)="open.set(false)" />
      </hlm-dialog-content>
    </hlm-dialog>
  `,
})
class ListPage {
  readonly open = signal(false);
  readonly dirty = signal(false);
  constructor() {
    pages.push(this);
  }
}

const pages: ListPage[] = [];

/** 后退与未保存修改：真实 Router、真实浏览器历史与真实 CDK 浮层，只替换确认框的答案。 */
describe('unsaved changes and browser history', () => {
  let confirm: ReturnType<typeof vi.fn>;
  let location: Location;
  let router: Router;
  let initialUrl: string;
  let canActivate: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    pages.length = 0;
    confirm = vi.fn().mockResolvedValue(false);
    canActivate = vi.fn().mockReturnValue(true);
    TestBed.configureTestingModule({
      providers: [
        provideAppRouter([
          { path: 'home', children: [] },
          { path: 'list', component: ListPage, ...guardUnsavedDialogs },
          {
            path: 'w/:workspace',
            children: [
              {
                path: 'list',
                component: ListPage,
                canActivate: [canActivate],
                ...guardUnsavedDialogs,
              },
            ],
          },
        ]),
        { provide: ConfirmService, useValue: { open: confirm } },
        ...provideTranslocoTesting(['en']),
      ],
    });
    location = TestBed.inject(Location);
    initialUrl = location.path(true);
    router = TestBed.inject(Router);
    await RouterTestingHarness.create();
    router.initialNavigation();
    await router.navigateByUrl('/home');
    await router.navigateByUrl('/list');
  });

  afterEach(() => location.replaceState(initialUrl));

  const dialog = () => document.querySelector('[role="dialog"]');
  const draft = () => document.querySelector<HTMLInputElement>('[data-testid="draft"]')!;

  async function openDialog(text = ''): Promise<void> {
    pages[0].open.set(true);
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    if (text) await userEvent.type(draft(), text);
  }

  it('closes a clean dialog and goes back without asking', async () => {
    await router.navigateByUrl('/list?page=2');
    await openDialog();

    location.back();

    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(location.path()).toBe('/list');
    expect(pages[0].open()).toBe(false);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('keeps the dialog and its input when going back is refused', async () => {
    await router.navigateByUrl('/list?page=2');
    await openDialog('abc');
    const input = draft();

    location.back();

    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(location.path()).toBe('/list?page=2'));
    expect(draft()).toBe(input);
    expect(input.value).toBe('abc');
    expect(pages[0].open()).toBe(true);
  });

  it('closes the dialog and moves back one entry when only the query changes', async () => {
    await router.navigateByUrl('/list?page=2');
    await openDialog('abc');
    confirm.mockResolvedValue(true);

    location.back();

    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(confirm).toHaveBeenCalledOnce();
    expect(location.path()).toBe('/list');
    // 页面没有换，弹窗由 app-dialog-close 关闭
    expect(pages).toHaveLength(1);
    expect(pages[0].open()).toBe(false);
  });

  it('asks before leaving for another page and removes the dialog with the page', async () => {
    await openDialog('abc');
    confirm.mockResolvedValue(true);

    location.back();

    await vi.waitFor(() => expect(location.path()).toBe('/home'));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    expect(confirm).toHaveBeenCalledOnce();
  });

  // 弹窗登记的是组件输入，下一次渲染才刷新：保存后同一轮里导航，守卫先读到的是保存前的值
  it('does not ask when the page navigates in the same turn as a successful save', async () => {
    await openDialog('abc');

    pages[0].dirty.set(false);
    await router.navigateByUrl('/home');

    expect(confirm).not.toHaveBeenCalled();
    expect(location.path()).toBe('/home');
  });

  it('asks once when the dialog is edited again after saving', async () => {
    await openDialog('abc');
    pages[0].dirty.set(false);
    await userEvent.type(draft(), 'd');

    await router.navigateByUrl('/home');

    expect(confirm).toHaveBeenCalledOnce();
    expect(location.path()).toBe('/list');
  });

  it('warns before unload only while an open dialog has changes', async () => {
    const blocked = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    await openDialog();
    expect(blocked()).toBe(false);
    await userEvent.type(draft(), 'abc');
    await vi.waitFor(() => expect(blocked()).toBe(true));

    pages[0].open.set(false);

    await vi.waitFor(() => expect(dialog()).toBeNull());
    await vi.waitFor(() => expect(blocked()).toBe(false));
  });

  // 页面被复用、只有父级参数变了：权限守卫仍要按新的工作区重新判断
  it('runs the route guards again when only a parent parameter changes', async () => {
    await router.navigateByUrl('/w/a/list');
    canActivate.mockClear();

    await router.navigateByUrl('/w/a/list?page=2');
    expect(canActivate).not.toHaveBeenCalled();

    canActivate.mockReturnValue(false);
    await router.navigateByUrl('/w/b/list');

    expect(canActivate).toHaveBeenCalledOnce();
    expect(location.path()).toBe('/w/a/list?page=2');
  });

  it('does not ask when the page changes its own query while a dialog has changes', async () => {
    await openDialog('abc');

    await router.navigateByUrl('/list?page=2');

    expect(confirm).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });
});
