import { OperationRecordOutputDto } from '../../../../dtos/operation-record.dto';

/**
 * 操作人；都缺失时为 undefined，由调用方显示"匿名"。宿主未下发 name claim 时只有标识。
 * `actorIsTarget`（服务端判定）为真时回落到目标名，前端不按动作码前缀猜。
 */
export function operationRecordActor(record: OperationRecordOutputDto): string | undefined {
  const fromTarget = record.actorIsTarget ? record.targetName : undefined;
  return record.actorName ?? record.actorId ?? fromTarget;
}

/** 失败原因：显示后端按当前语言渲染的 `failureMessage`，取不到时回落到原始码。 */
export function operationFailureReason(record: OperationRecordOutputDto): string | null {
  if (!record.failureCode) {
    return null;
  }
  return record.failureMessage ?? record.failureCode;
}
