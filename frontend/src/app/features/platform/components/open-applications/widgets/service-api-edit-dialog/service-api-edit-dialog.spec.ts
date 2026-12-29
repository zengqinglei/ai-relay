import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Observable, of } from 'rxjs';
import { userEvent } from 'vitest/browser';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import {
  CreateServiceApiInputDto,
  ServiceApiOutputDto,
  ServiceClientOutputDto,
  UpdateServiceApiInputDto,
} from '../../../../dtos/open-application.dto';
import { ServiceApiEditDialog } from './service-api-edit-dialog';

function client(clientId: string, kind: 'internal' | 'partner'): ServiceClientOutputDto {
  return {
    id: clientId,
    clientId,
    displayName: null,
    kind,
    scopes: [],
    clientCredentials: true,
    tokenExchange: false,
    exchangeTargets: [],
    partnerName: null,
    partnerContact: null,
    partnerNote: null,
    ownedApis: [],
    creationTime: null,
  };
}

@Component({
  imports: [ServiceApiEditDialog],
  template: `
    <app-service-api-edit-dialog
      [(visible)]="visible"
      [api]="api()"
      [clients]="clients"
      [saveAction]="saveAction"
    />
  `,
})
class HostComponent {
  readonly visible = signal(false);
  readonly api = signal<ServiceApiOutputDto | null>(null);
  readonly clients = [client('orders-service', 'internal'), client('acme', 'partner')];
  readonly saved: (CreateServiceApiInputDto | UpdateServiceApiInputDto)[] = [];
  readonly saveAction = (dto: CreateServiceApiInputDto | UpdateServiceApiInputDto) => {
    this.saved.push(dto);
    return of(undefined) as Observable<unknown>;
  };
}

/** 服务 API 对话框：名称与受众只在新建时可填，所属客户端只能选内部服务，停用只在编辑时出现。 */
describe('ServiceApiEditDialog', () => {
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

  function dialog(): ServiceApiEditDialog {
    return fixture.debugElement.children[0].componentInstance as ServiceApiEditDialog;
  }

  async function type(id: string, value: string): Promise<void> {
    const input = document.getElementById(id) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  it('creates an API with an internal owner and requires name, audience and owner', async () => {
    host.visible.set(true);
    await fixture.whenStable();
    expect(document.getElementById('service-api-disabled')).toBeNull();

    await dialog().save();
    expect(host.saved).toEqual([]);

    await type('service-api-name', ' orders.read ');
    await type('service-api-audience', 'https://orders.internal');
    const owner = document.getElementById('service-api-owner')!;
    await userEvent.click(owner);
    await expect.poll(() => owner.getAttribute('aria-expanded')).toBe('true');
    const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
    expect(options.map((option) => option.textContent?.trim())).toEqual(['orders-service']);
    await userEvent.click(options[0]);
    await fixture.whenStable();
    await dialog().save();

    expect(host.saved).toEqual([
      {
        name: 'orders.read',
        audience: 'https://orders.internal',
        displayName: null,
        ownerClientId: 'orders-service',
        exchangeTarget: false,
        external: false,
      },
    ]);
  });

  // 名称是更新接口的路由段：含斜杠的名称在提交前就拦下
  it('rejects a name with a slash', async () => {
    host.visible.set(true);
    await fixture.whenStable();
    await type('service-api-name', 'orders/read');

    const kinds = dialog()
      .apiForm.name()
      .errors()
      .map((error) => error.kind);
    expect(kinds).toEqual(['slashNotAllowed']);
  });

  it('locks name and audience when editing and sends the disabled switch', async () => {
    host.api.set({
      name: 'orders.read',
      audience: 'https://orders.internal',
      displayName: 'Orders',
      ownerClientId: 'legacy-owner',
      exchangeTarget: true,
      external: true,
      disabled: false,
      builtIn: false,
    });
    host.visible.set(true);
    await fixture.whenStable();

    expect((document.getElementById('service-api-name') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('service-api-audience') as HTMLInputElement).disabled).toBe(
      true,
    );
    // 存量数据的所属客户端不是内部服务时仍保留在选项里
    expect(dialog().ownerOptions()).toEqual(['legacy-owner', 'orders-service']);

    await userEvent.click(document.getElementById('service-api-disabled')!);
    await fixture.whenStable();
    await dialog().save();

    expect(host.saved).toEqual([
      {
        displayName: 'Orders',
        ownerClientId: 'legacy-owner',
        exchangeTarget: true,
        external: true,
        disabled: true,
      },
    ]);
  });
});
