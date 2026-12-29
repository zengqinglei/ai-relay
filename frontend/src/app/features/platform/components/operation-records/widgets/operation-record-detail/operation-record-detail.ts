import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';

import { AccountPreferencesService } from '../../../../../../core/services/account-preferences-service';
import { AppDate } from '../../../../../../shared/pipes/app-date-pipe';
import { OperationRecordOutputDto } from '../../../../dtos/operation-record.dto';
import { operationFailureReason } from './operation-record-texts';

/**
 * 一条操作记录的追查字段：目标标识、失败原因与技术详情、授权依据、操作人租户、链路标识。操作记录表的行展开
 * 与仪表盘的最近操作共用。表格被折叠的列由调用方以 `dt`/`dd` 投影进来，排在追查字段之前、共用同一个网格；
 * 列表里没有完整时间时由 `showTime` 补上。
 */
@Component({
  selector: 'app-operation-record-detail',
  // 裁掉本地化后只剩一项，prettier 会要求折成一行，与另一生成物冲突；固定书写形态
  // prettier-ignore
  imports: [
    AppDate,
    TranslocoDirective,
  ],
  templateUrl: './operation-record-detail.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OperationRecordDetail {
  protected readonly displayTimeZone = inject(AccountPreferencesService).timeZone;
  protected readonly displayLocale = inject(AccountPreferencesService).displayLocale;

  readonly record = input.required<OperationRecordOutputDto>();
  /** 列表里没有完整时间时补上（裁掉了时间列，或只显示了相对时间）。 */
  readonly showTime = input(false);

  protected readonly failure = computed(() => operationFailureReason(this.record()));
}
