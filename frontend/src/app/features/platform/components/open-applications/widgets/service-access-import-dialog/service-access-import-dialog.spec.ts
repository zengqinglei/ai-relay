import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EMPTY, Observable, of } from 'rxjs';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import {
  ServiceAccessManifestDto,
  ServiceAccessPreviewOutputDto,
} from '../../../../dtos/open-application.dto';
import { ServiceAccessImportDialog } from './service-access-import-dialog';

const MANIFEST: ServiceAccessManifestDto = {
  version: 1,
  serviceApis: [
    {
      name: 'orders.read',
      audience: 'https://orders.internal',
      displayName: 'Orders',
      ownerClientId: 'orders-service',
      exchangeTarget: true,
      external: false,
      disabled: false,
    },
  ],
  serviceClients: [
    {
      clientId: 'orders-service',
      displayName: 'Orders',
      scopes: ['orders.read'],
      clientCredentials: true,
      tokenExchange: false,
      exchangeTargets: [],
    },
  ],
};

const PREVIEW: ServiceAccessPreviewOutputDto = {
  created: [{ kind: 'serviceClient', name: 'orders-service', changes: [] }],
  aligned: [
    {
      kind: 'serviceApi',
      name: 'orders.read',
      changes: [{ field: 'ownerClientId', current: 'legacy-service', desired: 'orders-service' }],
    },
  ],
  extra: [{ kind: 'serviceClient', name: 'reports-service', changes: [] }],
};

@Component({
  imports: [ServiceAccessImportDialog],
  template: `
    <app-service-access-import-dialog
      [(visible)]="visible"
      [previewAction]="previewAction"
      [importAction]="importAction"
    />
  `,
})
class HostComponent {
  readonly visible = signal(false);
  readonly previewed: ServiceAccessManifestDto[] = [];
  readonly imported: ServiceAccessManifestDto[] = [];
  previewResult: Observable<ServiceAccessPreviewOutputDto> = of(PREVIEW);
  readonly previewAction = (manifest: ServiceAccessManifestDto) => {
    this.previewed.push(manifest);
    return this.previewResult;
  };
  readonly importAction = (manifest: ServiceAccessManifestDto) => {
    this.imported.push(manifest);
    return of(undefined) as Observable<unknown>;
  };
}

/** 导入服务访问清单：选文件 → 预览三类差异 → 确认应用；非法 JSON 就地提示、不发请求。 */
describe('ServiceAccessImportDialog', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [...provideTranslocoTesting(['en'])],
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    host.visible.set(true);
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  function dialog(): ServiceAccessImportDialog {
    return fixture.debugElement.children[0].componentInstance as ServiceAccessImportDialog;
  }

  // 对话框经 *hlmDialogPortal 渲染在 document 上的 CDK 浮层里
  async function pick(content: string): Promise<void> {
    const picker = document.querySelector<HTMLInputElement>('#service-access-file')!;
    const files = new DataTransfer();
    files.items.add(new File([content], 'service-access.json', { type: 'application/json' }));
    picker.files = files.files;
    const requests = host.previewed.length;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
    // 读文件是异步的：等到要么判为非法、要么发出了预览请求，再等预览结束
    await expect.poll(() => dialog().fileInvalid() || host.previewed.length > requests).toBe(true);
    await expect.poll(() => dialog().previewing()).toBe(false);
    await fixture.whenStable();
  }

  function section(key: string): HTMLElement {
    return document.querySelector<HTMLElement>(`[data-testid="service-access-${key}"]`)!;
  }

  it('previews the picked manifest in three groups and applies it on confirm', async () => {
    await pick(JSON.stringify(MANIFEST));

    expect(host.previewed).toEqual([MANIFEST]);
    expect(section('created').textContent).toContain('orders-service');
    const aligned = section('aligned').textContent ?? '';
    expect(aligned).toContain('orders.read');
    expect(aligned).toContain('legacy-service');
    expect(aligned).toContain('orders-service');
    expect(section('extra').textContent).toContain('reports-service');

    document.querySelector<HTMLButtonElement>('[data-testid="service-access-apply"]')!.click();
    await fixture.whenStable();

    expect(host.imported).toEqual([MANIFEST]);
  });

  it('flags a file that is not JSON in place without asking the server', async () => {
    await pick('{ not json');

    expect(dialog().fileInvalid()).toBe(true);
    // 文案随本地化形态不同（词条或英文），这里只断言就地出现了字段错误
    expect(document.querySelector('hlm-field-error')?.textContent?.trim()).toBeTruthy();
    expect(host.previewed).toEqual([]);
    expect(section('created')).toBeNull();
  });

  // 预览失败由调用方提示、以不发值完成：对话框留在选文件这一步
  it('stays on the file step when the preview fails', async () => {
    host.previewResult = EMPTY;

    await pick(JSON.stringify(MANIFEST));

    expect(host.previewed).toHaveLength(1);
    expect(dialog().preview()).toBeNull();
    expect(document.querySelector('#service-access-file')).not.toBeNull();
  });

  it('disables apply when the environment already matches the manifest', async () => {
    host.previewResult = of({ created: [], aligned: [], extra: [] });

    await pick(JSON.stringify(MANIFEST));

    expect(document.querySelector('[data-testid="service-access-no-changes"]')).not.toBeNull();
    expect(
      document.querySelector<HTMLButtonElement>('[data-testid="service-access-apply"]')!.disabled,
    ).toBe(true);
  });
});
