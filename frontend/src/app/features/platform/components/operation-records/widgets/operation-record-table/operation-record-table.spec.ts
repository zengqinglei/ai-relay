import { BreakpointObserver } from '@angular/cdk/layout';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { ComponentFixture, DeferBlockState, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Translation, TranslocoService } from '@jsverse/transloco';
import { of, Subject } from 'rxjs';

import { provideTranslocoTesting } from '../../../../../../core/i18n/transloco.testing';
import { AccountPreferencesService } from '../../../../../../core/services/account-preferences-service';
import { focusWithKeyboard } from '../../../../../../shared/utils/keyboard-focus.testing';
import { parkPointer } from '../../../../../../shared/utils/pointer.testing';
import { OperationRecordOutputDto } from '../../../../dtos/operation-record.dto';
import { OperationRecordTable } from './operation-record-table';

/**
 * 行展开：先按列定义顺序列出被折叠的数据列（与表头同一份标签），后接共用记录详情给出的追查字段；
 * 宽屏下已显示的操作人不再重复。
 */
describe('OperationRecordTable rows', () => {
  it('offers full targets on focus only for shortened or overflowing sentences', async () => {
    TestBed.configureTestingModule({
      // prettier-ignore
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en'], {
          getTranslation: () =>
            of({ operationRecords: { actions: { 'user.created': 'Created user {{target}}' } } }),
        }),
      ],
    });
    TestBed.inject(AccountPreferencesService);
    const fixture = TestBed.createComponent(OperationRecordTable);
    const target = '12345678-90ab-cdef-1234-567890abcdef';
    const longName = 'Long name '.repeat(40).trim();
    fixture.componentRef.setInput(
      'records',
      [target, 'Sam', longName].map((name, i) => ({
        id: String(i),
        action: 'user.created',
        targetId: target,
        targetName: i ? name : undefined,
        authorizationBasis: 'App.Users.Create',
        outcome: 'succeeded',
        creationTime: '2026-09-20T10:00:00Z',
      })),
    );
    const host = fixture.nativeElement as HTMLElement;
    host.style.display = 'block';
    host.style.width = '1100px';
    fixture.detectChanges();
    const [table] = await fixture.getDeferBlocks();
    await table.render(DeferBlockState.Complete);
    await fixture.whenStable();
    await parkPointer();
    const [shortened, short, long] = [...host.querySelectorAll<HTMLElement>('tbody tr')].map(
      (row) =>
        // 单元格自身的截断包层也以同一句开头；取最内层的句子元素
        [...row.querySelectorAll('span')]
          .filter((span) => span.textContent.trim().startsWith('Created user'))
          .at(-1)!,
    );
    expect(shortened.textContent).toContain('12345678…');
    expect(shortened.scrollWidth).toBeLessThanOrEqual(shortened.clientWidth);
    expect(short.tabIndex).toBe(-1);
    expect(long.scrollWidth).toBeGreaterThan(long.clientWidth);
    for (const [element, text] of [
      [shortened, target],
      [long, longName],
    ] as const) {
      expect(element.tabIndex).toBe(0);
      await focusWithKeyboard(element);
      const tooltip = () => document.querySelector('[role="tooltip"]');
      await expect.poll(() => tooltip()?.textContent?.trim()).toBe(`Created user ${text}`);
      element.blur();
      await expect.poll(tooltip).toBeNull();
    }
  });

  async function renderExpanded(breakpoints: Record<string, boolean>): Promise<HTMLElement> {
    await TestBed.configureTestingModule({
      imports: [OperationRecordTable],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en']),
        {
          provide: BreakpointObserver,
          useValue: { observe: () => of({ matches: true, breakpoints }) },
        },
      ],
    }).compileComponents();
    // 先建好设置上下文：它依赖的语言服务在首次渲染途中才创建会让结构指令重入
    TestBed.inject(AccountPreferencesService);
    const fixture: ComponentFixture<OperationRecordTable> =
      TestBed.createComponent(OperationRecordTable);
    fixture.componentRef.setInput('records', [
      {
        id: 'r-1',
        action: 'user.created',
        targetId: 'target-42',
        authorizationBasis: 'App.Users.Create',
        outcome: 'failed',
        failureCode: 'Order:Unknown',
        correlationId: 'trace-7',
        creationTime: '2026-09-20T10:00:00Z',
      } satisfies OperationRecordOutputDto,
    ]);
    fixture.detectChanges();
    const [table] = await fixture.getDeferBlocks();
    await table.render(DeferBlockState.Complete);

    const host = fixture.nativeElement as HTMLElement;
    const expander = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    // 展开箭头在每行首个数据列（时间）开头，与用户、角色等列表同一位置
    expect(expander.closest('td')).toBe(expander.closest('tr')!.querySelector('td'));
    expect(expander.getAttribute('aria-expanded')).toBe('false');
    expander.click();
    fixture.detectChanges();
    await fixture.whenStable();

    // 结果列在手机上收进展开详情，宽屏留在行内；两处是同一枚徽章
    const trigger = host.querySelector<HTMLButtonElement>(
      '[data-testid="operation-record-failed"] button',
    )!;
    const badge = trigger.querySelector<HTMLElement>('[hlmBadge]')!;
    expect(getComputedStyle(badge).whiteSpace).toBe('nowrap');
    expect(badge.scrollWidth).toBeLessThanOrEqual(badge.clientWidth);
    // 原因并进徽章按钮的可访问名称（status-badge 不用会被 Tooltip 删掉的 aria-describedby）
    expect(trigger.textContent).toContain('Order:Unknown');
    // 点徽章看原因不收起行
    trigger.click();
    fixture.detectChanges();
    expect(expander.getAttribute('aria-expanded')).toBe('true');

    return host.querySelector<HTMLElement>('app-operation-record-detail')!;
  }

  it('lists the collapsed columns first, then the trace fields, on a phone', async () => {
    const detail = await renderExpanded({});

    const labels = Array.from(detail.querySelectorAll('dt')).map((dt) => dt.textContent?.trim());
    // 测试用词条只返回键，不含本地化时是英文表的值；两种形态都按"操作人在目标之前"断言
    // 手机上收起的列按定义顺序在前（操作人、结果），再接追查字段
    expect(labels[0]).toMatch(/^(Operator|operationRecords\.table\.colActor)$/);
    expect(labels[1]).toMatch(/^(Outcome|operationRecords\.table\.colOutcome)$/);
    expect(labels[2]).toMatch(/^(Target|operationRecords\.table\.colTarget)$/);
    expect(detail.querySelector('[data-detail-column="actor"]')?.textContent).toMatch(
      /Anonymous|operationRecords\.table\.unknownActor/,
    );
    expect(detail.textContent).toContain('target-42');
    expect(detail.textContent).toContain('Order:Unknown');
    expect(detail.textContent).toContain('trace-7');
  });

  it('does not repeat the operator column in the detail when it is shown', async () => {
    const detail = await renderExpanded({
      '(min-width: 768px)': true,
      '(min-width: 1024px)': true,
    });

    expect(detail.querySelector('[data-detail-column]')).toBeNull();
    expect(detail.querySelector('dt')?.textContent?.trim()).toMatch(
      /^(Target|operationRecords\.table\.colTarget)$/,
    );
    expect(detail.textContent).toContain('trace-7');
  });
});

/** 操作句子取哪条词条随词条到达更新：首次渲染时词条可能未到，同步判断会把"未登记"缓存下来。 */
describe('OperationRecordTable action sentences', () => {
  it('switches from the raw code to the registered sentence once translations arrive', () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']);
    const translations = new Subject<Translation>();
    TestBed.configureTestingModule({
      imports: [OperationRecordTable],
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        ...provideTranslocoTesting(['en'], { getTranslation: () => translations }),
        {
          provide: BreakpointObserver,
          useValue: { observe: () => of({ matches: true, breakpoints: {} }) },
        },
      ],
    });
    TestBed.inject(AccountPreferencesService);
    const fixture = TestBed.createComponent(OperationRecordTable);
    const record = (id: string, action: string): OperationRecordOutputDto => ({
      id,
      action,
      targetId: 't-1',
      targetName: 'alice',
      authorizationBasis: 'App.Users.Create',
      outcome: 'succeeded',
      creationTime: '2026-09-20T10:00:00Z',
    });
    fixture.componentRef.setInput('records', [
      record('r-1', 'user.created'),
      record('r-2', 'order.shipped'),
    ]);
    const sentenceOf = (id: string) => fixture.componentInstance['recordTexts']().get(id)!.sentence;
    expect(sentenceOf('r-1').key).toBeNull();

    translations.next({
      operationRecords: { actions: { 'user.created': 'Created user {{target}}' } },
    });
    translations.complete();

    const sentence = sentenceOf('r-1');
    expect(sentence.key).not.toBeNull();
    expect(TestBed.inject(TranslocoService).translate(sentence.key!, sentence.params)).toBe(
      'Created user alice',
    );
    // 未登记的动作码仍原样显示：造一个假句子比显示机器码更糟
    expect(sentenceOf('r-2')).toEqual({ key: null, params: {}, text: 'order.shipped' });
  });
});
