import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, DeferBlockState, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TranslocoService } from '@jsverse/transloco';
import { page } from 'vitest/browser';

import globalEn from '../../../../../../../../public/i18n/en.json';
import openAppEn from '../../../../../../../../public/i18n/openApp/en.json';
import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import { readRowMenu } from '../../../../../../shared/utils/row-menu.testing';
import { ServiceClientOutputDto } from '../../../../dtos/open-application.dto';
import { ServiceClientTable } from './service-client-table';

/** 机器客户端表格的操作列：编辑与重置密钥平铺，删除在分隔线之后；窄屏全部收进菜单。 */
describe('ServiceClientTable', () => {
  let fixture: ComponentFixture<ServiceClientTable>;

  function client(overrides: Partial<ServiceClientOutputDto> = {}): ServiceClientOutputDto {
    return {
      id: 'orders-sync',
      clientId: 'orders-sync',
      displayName: 'Orders sync',
      kind: 'internal',
      scopes: ['orders.read', 'billing.read'],
      clientCredentials: true,
      tokenExchange: true,
      exchangeTargets: ['orders.read'],
      partnerName: null,
      partnerContact: null,
      partnerNote: null,
      ownedApis: [],
      creationTime: '2026-01-01T00:00:00Z',
      ...overrides,
    };
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ServiceClientTable],
      // prettier-ignore
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
      ],
    }).compileComponents();
    const transloco = TestBed.inject(TranslocoService);
    transloco.setTranslation(globalEn, 'en');
    transloco.setTranslation(openAppEn, 'openApp/en');
    fixture = TestBed.createComponent(ServiceClientTable);
  });

  async function render(clients: ServiceClientOutputDto[]): Promise<HTMLElement> {
    fixture.componentRef.setInput('clients', clients);
    for (const block of await fixture.getDeferBlocks()) {
      await block.render(DeferBlockState.Complete);
    }
    await fixture.whenStable();
    return fixture.nativeElement as HTMLElement;
  }

  // 名称与 Client ID 各占一行：同排时窄容器里两者都只剩几个字
  it('gives the name the full width of the identity column', async () => {
    await page.viewport(1280, 800);
    const host = await render([
      client({
        clientId: 'orders-synchronization-service-production',
        displayName: 'Orders synchronization service',
      }),
    ]);
    host.style.display = 'block';
    host.style.width = '753px';
    onTestFinished(() => host.removeAttribute('style'));

    // 收列前名称还是宽屏的宽度，等收到平板档再量
    await expect
      .poll(() => host.querySelector('[data-table-fit]')?.getAttribute('data-table-fit'))
      .toBe('tablet');
    expect(host.querySelector('tbody .truncate.font-medium')!.clientWidth).toBeGreaterThanOrEqual(
      84,
    );
  });

  // 三项操作不超过平铺上限：桌面端全部平铺，破坏性的两项用 destructive 样式；<sm 全部收进菜单
  it('lays all three actions flat and moves them into the menu on narrow screens', async () => {
    await page.viewport(1280, 800);
    onTestFinished(() => page.viewport(1280, 800));
    const host = await render([client()]);
    const settle = () => fixture.whenStable();

    const flat = Array.from(host.querySelectorAll<HTMLElement>('tbody button ng-icon'))
      .filter((icon) => icon.checkVisibility())
      .map((icon) => {
        const name = icon.getAttribute('name');
        return icon.closest('button')!.classList.contains('text-destructive') ? `!${name}` : name;
      });
    expect(flat).toEqual(['lucidePencil', '!lucideRefreshCw', '!lucideTrash2']);
    expect(host.querySelector('tbody button[aria-haspopup="menu"]')).toBeNull();

    await page.viewport(390, 844);
    await expect
      .poll(() => host.querySelector('tbody button[aria-haspopup="menu"]'))
      .not.toBeNull();
    const trigger = host.querySelector<HTMLElement>('tbody button[aria-haspopup="menu"]')!;
    expect(await readRowMenu(trigger, settle)).toEqual([
      'lucidePencil',
      '|',
      '!lucideRefreshCw',
      '!lucideTrash2',
    ]);
  });

  it('emits the row for each action', async () => {
    await page.viewport(1280, 800);
    const row = client();
    const host = await render([row]);
    const emitted: string[] = [];
    fixture.componentInstance.edit.subscribe((value) => emitted.push(`edit:${value.id}`));
    fixture.componentInstance.resetSecret.subscribe((value) => emitted.push(`reset:${value.id}`));
    fixture.componentInstance.delete.subscribe((value) => emitted.push(`delete:${value.id}`));

    for (const icon of ['lucidePencil', 'lucideRefreshCw', 'lucideTrash2']) {
      host.querySelector<HTMLButtonElement>(`tbody button:has(ng-icon[name="${icon}"])`)!.click();
    }

    expect(emitted).toEqual([`edit:${row.id}`, `reset:${row.id}`, `delete:${row.id}`]);
  });

  it('summarizes the callable APIs, the kind and the exchange state', async () => {
    await page.viewport(1800, 900);
    onTestFinished(() => page.viewport(1280, 800));
    const host = await render([
      client(),
      client({
        id: 'acme',
        clientId: 'acme',
        kind: 'partner',
        scopes: [],
        tokenExchange: false,
        exchangeTargets: [],
      }),
    ]);

    const [internalRow, partnerRow] = Array.from(host.querySelectorAll('tbody tr'));
    expect(
      internalRow.querySelector('[data-testid="service-client-scopes-summary"]')?.textContent,
    ).toMatch(/orders\.read\s*\+1/);
    expect(internalRow.textContent).toContain('Internal service');
    expect(internalRow.textContent).toContain('On (1)');
    expect(partnerRow.textContent).toContain('External partner');
    expect(partnerRow.textContent).toContain('Off');
    expect(partnerRow.querySelector('[data-testid="service-client-scopes-summary"]')).toBeNull();
  });
});
