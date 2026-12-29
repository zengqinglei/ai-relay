import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Observable, of } from 'rxjs';
import { userEvent } from 'vitest/browser';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import {
  CreateServiceClientInputDto,
  ServiceApiOutputDto,
  ServiceClientKind,
  ServiceClientOutputDto,
  UpdateServiceClientInputDto,
} from '../../../../dtos/open-application.dto';
import { ServiceClientEditDialog } from './service-client-edit-dialog';

function api(name: string, overrides: Partial<ServiceApiOutputDto> = {}): ServiceApiOutputDto {
  return {
    name,
    audience: `https://${name}.internal`,
    displayName: null,
    ownerClientId: 'owner-service',
    exchangeTarget: true,
    external: false,
    disabled: false,
    builtIn: false,
    ...overrides,
  };
}

@Component({
  imports: [ServiceClientEditDialog],
  template: `
    <app-service-client-edit-dialog
      [(visible)]="visible"
      [client]="client()"
      [kind]="kind()"
      [apis]="apis()"
      [saveAction]="saveAction"
    />
  `,
})
class HostComponent {
  readonly visible = signal(false);
  readonly client = signal<ServiceClientOutputDto | null>(null);
  readonly kind = signal<ServiceClientKind>('internal');
  readonly apis = signal<ServiceApiOutputDto[]>([
    api('orders.read', { external: true }),
    api('billing.write'),
    api('audit.read', { exchangeTarget: false }),
    api('legacy.reports', { disabled: true }),
  ]);
  readonly saved: (CreateServiceClientInputDto | UpdateServiceClientInputDto)[] = [];
  readonly saveAction = (dto: CreateServiceClientInputDto | UpdateServiceClientInputDto) => {
    this.saved.push(dto);
    return of(undefined) as Observable<unknown>;
  };
}

/** 机器客户端对话框：按 API 勾选授权，交换目标自动带上 API；合作方只见对外开放的 API、没有交换区。 */
describe('ServiceClientEditDialog', () => {
  let fixture: ComponentFixture<HostComponent>;
  let host: HostComponent;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      imports: [HostComponent],
      providers: [...provideTranslocoTesting(['en'])],
    });
    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  function dialog(): ServiceClientEditDialog {
    return fixture.debugElement.children[0].componentInstance as ServiceClientEditDialog;
  }

  async function open(kind: ServiceClientKind, client: ServiceClientOutputDto | null = null) {
    host.kind.set(kind);
    host.client.set(client);
    host.visible.set(true);
    await fixture.whenStable();
  }

  /** 勾选列表里各项的 API 名（显示在名称后面的等宽文字）。 */
  function listed(testId: string): string[] {
    return Array.from(
      document.querySelectorAll(`[data-testid="${testId}"] label .font-mono`),
      (item) => item.textContent?.trim() ?? '',
    );
  }

  async function check(id: string): Promise<void> {
    await userEvent.click(document.getElementById(id)!);
    await fixture.whenStable();
  }

  function checkboxFor(testId: string, text: string): string {
    const label = Array.from(
      document.querySelectorAll<HTMLLabelElement>(`[data-testid="${testId}"] label`),
    ).find((item) => item.textContent?.includes(text));
    expect(label, `${testId} ${text}`).toBeDefined();
    return label!.htmlFor;
  }

  async function typeClientId(value: string): Promise<void> {
    const input = document.getElementById('service-client-id') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  it('auto-checks the API when an exchange target is picked and submits the grant', async () => {
    await open('internal');
    await typeClientId('orders-sync');
    expect(listed('service-client-scopes')).toEqual(['orders.read', 'billing.write', 'audit.read']);

    await check('service-client-token-exchange');
    // 只有可作交换目标的 API 出现在目标里
    expect(listed('service-client-targets')).toEqual([
      'https://orders.read.internal',
      'https://billing.write.internal',
    ]);
    await check(checkboxFor('service-client-targets', 'billing.write'));
    await check(checkboxFor('service-client-scopes', 'audit.read'));
    await dialog().save();

    expect(host.saved).toEqual([
      {
        clientId: 'orders-sync',
        kind: 'internal',
        displayName: null,
        scopes: ['billing.write', 'audit.read'],
        clientCredentials: true,
        tokenExchange: true,
        exchangeTargets: ['billing.write'],
        partnerName: null,
        partnerContact: null,
        partnerNote: null,
      },
    ]);
  });

  it('drops the exchange target when its API is unchecked or exchange is turned off', async () => {
    await open('internal');
    await typeClientId('orders-sync');
    await check('service-client-token-exchange');
    await check(checkboxFor('service-client-targets', 'orders.read'));
    await check(checkboxFor('service-client-scopes', 'orders.read'));
    await dialog().save();
    expect(host.saved.at(-1)).toMatchObject({ scopes: [], exchangeTargets: [] });

    await check(checkboxFor('service-client-targets', 'billing.write'));
    await check('service-client-token-exchange');
    await dialog().save();
    expect(host.saved.at(-1)).toMatchObject({
      scopes: ['billing.write'],
      tokenExchange: false,
      exchangeTargets: [],
    });
  });

  it('offers partners only the external APIs and no token exchange', async () => {
    await open('partner');
    await typeClientId('acme');
    expect(listed('service-client-scopes')).toEqual(['orders.read']);
    expect(document.getElementById('service-client-token-exchange')).toBeNull();

    (document.getElementById('service-client-partner-name') as HTMLInputElement).value = ' ACME ';
    document.getElementById('service-client-partner-name')!.dispatchEvent(new Event('input'));
    await check(checkboxFor('service-client-scopes', 'orders.read'));
    await dialog().save();

    expect(host.saved).toEqual([
      expect.objectContaining({
        clientId: 'acme',
        kind: 'partner',
        scopes: ['orders.read'],
        tokenExchange: false,
        exchangeTargets: [],
        partnerName: 'ACME',
      }),
    ]);
  });

  it('rejects malformed client IDs and the -service suffix for partners', async () => {
    await open('partner');
    for (const [value, kind] of [
      ['A', 'clientIdPattern'],
      ['acme-service', 'clientIdReserved'],
    ]) {
      await typeClientId(value);
      expect(
        dialog()
          .clientForm.clientId()
          .errors()
          .map((error) => error.kind),
      ).toEqual([kind]);
    }
    await dialog().save();
    expect(host.saved).toEqual([]);
  });

  it('keeps a granted disabled API but cannot check it again once removed', async () => {
    await open('internal', {
      id: 'reports',
      clientId: 'reports-service',
      displayName: 'Reports',
      kind: 'internal',
      scopes: ['legacy.reports'],
      clientCredentials: false,
      tokenExchange: true,
      exchangeTargets: ['legacy.reports'],
      partnerName: null,
      partnerContact: null,
      partnerNote: null,
      ownedApis: [],
      creationTime: null,
    });
    expect(listed('service-client-scopes')).toContain('legacy.reports');
    await dialog().save();
    expect(host.saved.at(-1)).toEqual({
      displayName: 'Reports',
      scopes: ['legacy.reports'],
      clientCredentials: false,
      tokenExchange: true,
      exchangeTargets: ['legacy.reports'],
      partnerName: null,
      partnerContact: null,
      partnerNote: null,
    });

    const id = checkboxFor('service-client-scopes', 'legacy.reports');
    await check(id);
    expect(
      document.getElementById(id)!.closest('hlm-checkbox')!.hasAttribute('data-disabled'),
    ).toBe(true);
    await dialog().save();
    expect(host.saved.at(-1)).toMatchObject({ scopes: [], exchangeTargets: [] });
  });
});
