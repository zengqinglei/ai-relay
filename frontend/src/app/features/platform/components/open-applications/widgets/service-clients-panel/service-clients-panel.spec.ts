import { HttpErrorResponse, provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { ComponentFixture, DeferBlockState, TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { toast } from '@spartan-ng/brain/sonner';
import { of, throwError } from 'rxjs';
import { page, userEvent } from 'vitest/browser';

import {
  confirmWithCode,
  confirmWithPassword,
  reauthenticateClosed,
  reauthenticateForm,
  reauthenticationAuthStub,
  reauthenticationRequired,
} from '../../../../../../core/components/reauthenticate-dialog/reauthenticate-dialog.testing';
import { ApplicationHttpError } from '../../../../../../core/errors/application-http-error';
import { ConfirmService } from '../../../../../../core/feedback/confirm-service';
import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../../../core/services/account-preferences-service';
import { AuthService } from '../../../../../../core/services/auth-service';
import {
  ServiceAccessManifestDto,
  ServiceClientOutputDto,
} from '../../../../dtos/open-application.dto';
import { OpenApplicationService } from '../../../../services/open-application-service';
import { ServiceClientsPanel } from './service-clients-panel';

import type { MockedObject } from 'vitest';

function rejection(code: string, status = 400, detail = code): ApplicationHttpError {
  return ApplicationHttpError.from(new HttpErrorResponse({ status, error: { code, detail } }));
}

function client(overrides: Partial<ServiceClientOutputDto> = {}): ServiceClientOutputDto {
  return {
    id: 'orders-sync',
    clientId: 'orders-sync',
    displayName: 'Orders sync',
    kind: 'internal',
    scopes: ['orders.read'],
    clientCredentials: true,
    tokenExchange: false,
    exchangeTargets: [],
    partnerName: null,
    partnerContact: null,
    partnerNote: null,
    ownedApis: [],
    creationTime: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

/** 机器客户端页签：URL 里的筛选、写操作的确认身份重试与删除被拒时的说明。 */
describe('ServiceClientsPanel', () => {
  let fixture: ComponentFixture<ServiceClientsPanel>;
  let component: ServiceClientsPanel;
  let router: Router;
  let service: Pick<
    MockedObject<OpenApplicationService>,
    | 'getServiceClients'
    | 'getServiceApis'
    | 'createServiceClient'
    | 'updateServiceClient'
    | 'resetServiceClientSecret'
    | 'deleteServiceClient'
    | 'exportServiceAccess'
    | 'previewServiceAccess'
    | 'importServiceAccess'
  >;
  let auth: ReturnType<typeof reauthenticationAuthStub>;
  const rows = [
    client(),
    client({ id: 'acme', clientId: 'acme', displayName: 'ACME Logistics', kind: 'partner' }),
  ];

  beforeEach(async () => {
    auth = reauthenticationAuthStub();
    service = {
      getServiceClients: vi.fn().mockReturnValue(of(rows)),
      getServiceApis: vi.fn().mockReturnValue(of([])),
      createServiceClient: vi.fn(),
      updateServiceClient: vi.fn(),
      resetServiceClientSecret: vi.fn(),
      deleteServiceClient: vi.fn(),
      exportServiceAccess: vi.fn(),
      previewServiceAccess: vi.fn(),
      importServiceAccess: vi.fn(),
    };
    await TestBed.configureTestingModule({
      imports: [ServiceClientsPanel],
      providers: [
        provideRouter([{ path: 'platform/open-applications', children: [] }]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
        {
          provide: AuthService,
          useValue: {
            currentUser: signal({ id: 'admin', hasPassword: true }),
            loadUser: () => of(undefined),
            ...auth,
          },
        },
        { provide: ConfirmService, useValue: { open: () => Promise.resolve(true) } },
        { provide: OpenApplicationService, useValue: service },
      ],
    }).compileComponents();
    router = TestBed.inject(Router);
    await router.navigate(['/platform/open-applications'], { queryParams: { tab: 'clients' } });
    TestBed.inject(AccountPreferencesService);
    fixture = TestBed.createComponent(ServiceClientsPanel);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  it('filters by kind and keyword from the URL', async () => {
    expect(component.rows()).toHaveLength(2);

    await router.navigate([], { queryParams: { tab: 'clients', kind: 'partner' } });
    await fixture.whenStable();
    expect(component.rows().map((row) => row.id)).toEqual(['acme']);

    await router.navigate([], { queryParams: { tab: 'clients', keyword: 'orders' } });
    await fixture.whenStable();
    expect(component.rows().map((row) => row.id)).toEqual(['orders-sync']);
  });

  // 刷新失败与列表一致：清空行，原位显示失败与重试，不弹提示
  it('clears the rows and retries in place when a refresh fails', async () => {
    const notify = vi.spyOn(toast, 'error').mockImplementation(() => '');
    service.getServiceClients.mockReturnValueOnce(throwError(() => new Error('offline')));
    component.reloadList();
    await fixture.whenStable();
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const create = () =>
      host.querySelector<HTMLButtonElement>('[data-testid="service-client-create"]')!;
    expect(component.rows()).toEqual([]);
    expect(component.loadError()).toBe('offline');
    expect(notify).not.toHaveBeenCalled();
    // 服务 API 也已清空，新建表单选不了作用域：读取失败时禁用入口
    expect(create().disabled).toBe(true);
    // 表格包在 @defer 里，测试环境不会自己渲染它
    const [deferred] = await fixture.getDeferBlocks();
    await deferred.render(DeferBlockState.Complete);
    host.querySelector<HTMLButtonElement>('[data-testid="list-retry"]')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(component.rows()).toHaveLength(2);
    expect(component.loadError()).toBeNull();
    expect(create().disabled).toBe(false);
  });

  // 本地筛选：清除只改 URL 与搜索框，结果从已加载的数据恢复，不重新请求
  it('clears the kind and search from the filtered empty state and restores the rows locally', async () => {
    await router.navigate([], {
      queryParams: { tab: 'clients', kind: 'partner', keyword: 'orders' },
    });
    await fixture.whenStable();
    // 表格包在 @defer 里，测试环境不会自己渲染它
    const [deferred] = await fixture.getDeferBlocks();
    await deferred.render(DeferBlockState.Complete);
    const host = fixture.nativeElement as HTMLElement;
    expect(component.rows()).toHaveLength(0);
    const requests = service.getServiceClients.mock.calls.length;
    const clear = host.querySelector<HTMLButtonElement>('[data-testid="list-clear-filters"]');
    expect(clear).not.toBeNull();

    clear!.click();
    await fixture.whenStable();

    expect(router.parseUrl(router.url).queryParams).toEqual({ tab: 'clients' });
    expect(component.searchQuery()).toBe('');
    expect(component.rows()).toHaveLength(2);
    expect(service.getServiceClients).toHaveBeenCalledTimes(requests);
    expect(host.querySelector('[data-testid="list-clear-filters"]')).toBeNull();
    expect(host.textContent).toContain('ACME Logistics');
  });

  // 没有第二因子的管理员超出有效期：口令确认后原样重发，请求体不带任何证明
  it('confirms the administrator with the password and replays the save', async () => {
    service.updateServiceClient
      .mockReturnValueOnce(
        throwError(() => reauthenticationRequired('Auth:ReauthenticationRequired')),
      )
      .mockReturnValueOnce(of(client()));
    component.openEditDialog(rows[0]);
    const data = {
      displayName: 'Orders sync',
      scopes: ['orders.read'],
      clientCredentials: true,
      tokenExchange: false,
      exchangeTargets: [],
    };

    component.handleSave(data).subscribe();
    await fixture.whenStable();
    expect(service.updateServiceClient).toHaveBeenCalledWith('orders-sync', data);
    await expect.poll(() => reauthenticateForm()).not.toBeNull();

    await confirmWithPassword(fixture, 'admin-password');

    expect(auth.verifyPassword).toHaveBeenCalledExactlyOnceWith('admin-password');
    expect(service.updateServiceClient).toHaveBeenCalledTimes(2);
    expect(service.updateServiceClient).toHaveBeenLastCalledWith('orders-sync', data);
    expect(await reauthenticateClosed(fixture)).toBe(true);
    expect(component.editDialogVisible()).toBe(false);
  });

  it('shows the reset secret once after a step-up verification', async () => {
    service.resetServiceClientSecret
      .mockReturnValueOnce(throwError(() => reauthenticationRequired()))
      .mockReturnValueOnce(of({ clientSecret: 'new-secret' }));

    const pending = component.handleResetSecret(rows[0]);
    await expect.poll(() => reauthenticateForm()).not.toBeNull();
    await confirmWithCode(fixture, '123456');
    await pending;

    expect(auth.completeStepUp).toHaveBeenCalledExactlyOnceWith({ code: '123456' });
    expect(service.resetServiceClientSecret).toHaveBeenLastCalledWith('orders-sync');
    expect(component.secretDialogVisible()).toBe(true);
    expect(component.secretKind()).toBe('reset');
    expect(component.secretValue()).toBe('new-secret');
    expect(component.secretClient()).toEqual({
      clientId: 'orders-sync',
      displayName: 'Orders sync',
    });
  });

  // 服务端把仍归它所属的 API 名单写在错误说明里，页面照常显示说明
  it('shows the server explanation when the client still owns service APIs', async () => {
    const error = vi.spyOn(toast, 'error').mockImplementation(() => '');
    const detail = 'The client still owns service APIs: orders.read, billing.write';
    service.deleteServiceClient.mockReturnValueOnce(
      throwError(() => rejection('ServiceClient:OwnsServiceApi', 409, detail)),
    );

    await component.handleDelete(client({ ownedApis: ['orders.read', 'billing.write'] }));

    expect(service.deleteServiceClient).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledOnce();
    expect(String(error.mock.calls[0][1]?.description)).toContain(detail);
  });

  const manifest: ServiceAccessManifestDto = {
    version: 1,
    serviceApis: [],
    serviceClients: [
      {
        clientId: 'orders-service',
        displayName: 'Orders',
        scopes: [],
        clientCredentials: true,
        tokenExchange: false,
        exchangeTargets: [],
      },
      {
        clientId: 'billing-service',
        displayName: null,
        scopes: [],
        clientCredentials: true,
        tokenExchange: false,
        exchangeTargets: [],
      },
    ],
  };

  it('keeps refresh beside the menu and moves only export and import into it on narrow screens', async () => {
    const element = fixture.nativeElement as HTMLElement;
    const trigger = element.querySelector<HTMLButtonElement>(
      '[data-testid="service-access-more"]',
    )!;
    const exportButton = element.querySelector<HTMLElement>(
      '[data-testid="service-access-export"]',
    )!;
    await page.viewport(2400, 900);
    onTestFinished(() => page.viewport(1280, 800));
    await expect.poll(() => trigger.checkVisibility()).toBe(false);
    expect(exportButton.checkVisibility()).toBe(true);

    await page.viewport(390, 844);
    onTestFinished(() => document.querySelector('.cdk-overlay-container')?.remove());
    await expect.poll(() => exportButton.checkVisibility()).toBe(false);
    const refresh = element.querySelector<HTMLButtonElement>('button[data-toolbar-action]')!;
    expect(refresh.checkVisibility()).toBe(true);
    expect(refresh.ariaLabel).toMatch(/refresh/i);
    expect(refresh.offsetWidth).toBe(refresh.offsetHeight);

    await userEvent.click(trigger);
    await expect.poll(() => trigger.getAttribute('aria-expanded')).toBe('true');
    await fixture.whenStable();

    const items = Array.from(
      document.querySelectorAll('[data-slot="dropdown-menu"] [hlmDropdownMenuItem]'),
    ).map((item) => item.getAttribute('data-testid'));
    expect(items).toEqual(['service-access-more-export', 'service-access-more-import']);

    await userEvent.click(
      document.querySelector<HTMLElement>('[data-testid="service-access-more-import"]')!,
    );
    expect(component.importDialogVisible()).toBe(true);
  });

  it('downloads the exported manifest as formatted JSON', async () => {
    const anchors: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      anchors.push(this);
    });
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:stub');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
    service.exportServiceAccess.mockReturnValueOnce(of(manifest));

    (
      fixture.nativeElement.querySelector('[data-testid="service-access-export"]') as HTMLElement
    ).click();
    await fixture.whenStable();

    expect(anchors.map((anchor) => anchor.download)).toEqual(['service-access.json']);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(await blob.text()).toBe(`${JSON.stringify(manifest, null, 2)}\n`);
  });

  it('imports after confirming the administrator and reveals each new secret once', async () => {
    const success = vi.spyOn(toast, 'success').mockImplementation(() => '');
    service.importServiceAccess
      .mockReturnValueOnce(
        throwError(() => reauthenticationRequired('Auth:ReauthenticationRequired')),
      )
      .mockReturnValueOnce(
        of({
          preview: { created: [], aligned: [], extra: [] },
          secrets: [
            { clientId: 'orders-service', clientSecret: 'secret-orders' },
            { clientId: 'billing-service', clientSecret: 'secret-billing' },
          ],
        }),
      );
    component.openImportDialog();
    await fixture.whenStable();

    component.handleImport(manifest).subscribe();
    await expect.poll(() => reauthenticateForm()).not.toBeNull();
    await confirmWithPassword(fixture, 'admin-password');

    expect(auth.verifyPassword).toHaveBeenCalledExactlyOnceWith('admin-password');
    expect(service.importServiceAccess).toHaveBeenCalledTimes(2);
    expect(service.importServiceAccess).toHaveBeenLastCalledWith({ manifest });
    expect(await reauthenticateClosed(fixture)).toBe(true);
    expect(component.importDialogVisible()).toBe(false);
    expect(service.getServiceClients).toHaveBeenCalledTimes(2);

    expect(component.secretDialogVisible()).toBe(true);
    expect(component.secretKind()).toBe('created');
    expect(component.secretValue()).toBe('secret-orders');
    expect(component.secretClient()).toEqual({ clientId: 'orders-service', displayName: 'Orders' });

    component.onSecretDialogVisibleChange(false);
    await expect.poll(() => component.secretValue()).toBe('secret-billing');
    expect(component.secretDialogVisible()).toBe(true);
    expect(component.secretClient()).toEqual({
      clientId: 'billing-service',
      displayName: undefined,
    });

    component.onSecretDialogVisibleChange(false);
    await fixture.whenStable();
    expect(component.secretDialogVisible()).toBe(false);
    expect(component.secretValue()).toBe('');
    // 密钥只进揭示弹窗，不进提示
    expect(JSON.stringify(success.mock.calls)).not.toContain('secret-');
  });

  it('reveals secrets from the response even when the file uses other property casing', async () => {
    service.importServiceAccess.mockReturnValueOnce(
      of({
        preview: { created: [], aligned: [], extra: [] },
        secrets: [
          { clientId: 'orders-service', clientSecret: 'secret-orders' },
          { clientId: 'billing-service', clientSecret: 'secret-billing' },
        ],
      }),
    );
    // 服务端按不区分大小写绑定，这样的手写文件也能应用
    const handWritten = {
      Version: 1,
      ServiceClients: [{ ClientId: 'orders-service', DisplayName: 'Orders' }],
    } as unknown as ServiceAccessManifestDto;

    component.handleImport(handWritten).subscribe();
    await fixture.whenStable();

    expect(component.secretValue()).toBe('secret-orders');
    expect(component.secretClient()).toEqual({ clientId: 'orders-service', displayName: 'Orders' });
    component.onSecretDialogVisibleChange(false);
    await expect.poll(() => component.secretValue()).toBe('secret-billing');
    expect(component.secretClient()).toEqual({
      clientId: 'billing-service',
      displayName: undefined,
    });
  });
});
