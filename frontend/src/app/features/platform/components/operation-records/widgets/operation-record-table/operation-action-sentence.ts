import { translateObjectSignal } from '@jsverse/transloco';

import { textAt } from '../../../../../../core/i18n/translation-text';
import { OperationRecordOutputDto } from '../../../../dtos/operation-record.dto';

/** 「操作内容」那句话：`key` 非空时模板经 t 取词条并填 `params`，否则直接显示 `text`。 */
export interface ActionSentence {
  key: string | null;
  params: Record<string, string>;
  fullParams?: Record<string, string>;
  text: string;
  fullText?: string;
  shortened?: boolean;
}

/**
 * 取「操作内容」句子的函数，操作记录表格与仪表盘的最近操作共用。须在注入上下文中调用；返回的函数读取
 * 词条信号，放进 `computed` 里随语言切换重算。整句进语言包，不拼片段（各语言语序不同）。目标降级：
 * 名称 → 截断的标识 → 无目标（`-`）走 `actionsNoTarget`；未登记的动作码显示裸码，不造假句子。
 */
export function injectOperationActionSentence(): (
  record: OperationRecordOutputDto,
) => ActionSentence {
  // 动作句子模板整段取成对象，只用来判断动作码登记了没有：句子本身在模板里经 t 带参数取。
  const actionTexts = translateObjectSignal(
    'operationRecords.actions',
    {},
    { scope: 'operationRecords' },
  );
  const actionNoTargetTexts = translateObjectSignal(
    'operationRecords.actionsNoTarget',
    {},
    { scope: 'operationRecords' },
  );

  return (record): ActionSentence => {
    if (record.targetId === '-' && textAt(actionNoTargetTexts(), record.action) !== undefined) {
      return { key: `operationRecords.actionsNoTarget.${record.action}`, params: {}, text: '' };
    }

    if (textAt(actionTexts(), record.action) === undefined) {
      return { key: null, params: {}, text: record.action };
    }
    const target = operationTargetDisplay(record);
    const fullTarget = record.targetName || record.targetId;
    return {
      key: `operationRecords.actions.${record.action}`,
      params: { target },
      fullParams: { target: fullTarget },
      shortened: target !== fullTarget,
      text: '',
    };
  };
}

/** 目标的显示形态：无名称（如授权阶段被拒）时退到截断的标识，避免 36 位 GUID 撑开整行。 */
export function operationTargetDisplay(record: OperationRecordOutputDto): string {
  if (record.targetName) {
    return record.targetName;
  }
  return record.targetId.length > 12 ? `${record.targetId.slice(0, 8)}…` : record.targetId;
}
