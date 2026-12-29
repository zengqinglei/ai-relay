import { FieldTree, ValidationError } from '@angular/forms/signals';

import { ApplicationHttpError, applicationErrorMessage } from './application-http-error';

type AnyField = ValidationError.WithFieldTree['fieldTree'];

/**
 * 不显示错误的字段：Signal Forms 不校验禁用、隐藏与只读字段，挂上去的错误也不会出现。
 * 表单可能在提交期间整体锁定，因此由提交入口在发出请求之前取。
 */
export function silentFormFields<T>(
  fields: FieldTree<T>,
  aliases: Readonly<Record<string, AnyField>> = {},
): ReadonlySet<AnyField> {
  return new Set(
    [...declaredFields(fields, aliases).values()].filter((field) => {
      const state = field();
      return state.disabled() || state.hidden() || state.readonly();
    }),
  );
}

/**
 * 已声明字段才参与匹配；DTO 别名、嵌套与索引路径由调用处显式指向字段。
 * 指向 `silent` 字段的错误进入总提示。
 */
export function mapFormErrors<T>(
  error: unknown,
  fields: FieldTree<T>,
  aliases: Readonly<Record<string, AnyField>> = {},
  fallbackMessage = 'The request could not be completed.',
  silent = silentFormFields(fields, aliases),
): { errors: ValidationError.WithFieldTree[]; message: string | null } {
  if (!(error instanceof ApplicationHttpError) || !error.details.length) {
    return { errors: [], message: applicationErrorMessage(error) };
  }
  const declared = declaredFields(fields, aliases);
  const errors: ValidationError.WithFieldTree[] = [];
  const remaining: string[] = [];
  let missingMessage = false;
  for (const item of error.details) {
    const fieldTree = item.field ? declared.get(item.field.toLowerCase()) : undefined;
    if (fieldTree && !silent.has(fieldTree) && item.detail) {
      errors.push({ kind: 'server', message: item.detail, fieldTree });
    } else {
      if (item.detail) remaining.push(item.detail);
      else missingMessage = true;
    }
  }
  // 混合响应里的纯错误码不能再次回显已经挂到字段上的摘要。
  if (missingMessage) remaining.push(errors.length ? fallbackMessage : error.message);
  return { errors, message: remaining.length ? [...new Set(remaining)].join('\n') : null };
}

function declaredFields<T>(
  fields: FieldTree<T>,
  aliases: Readonly<Record<string, AnyField>>,
): Map<string, AnyField> {
  const declared = new Map<string, AnyField>();
  for (const key of Object.keys(fields)) {
    declared.set(key.toLowerCase(), (fields as Record<string, AnyField>)[key]);
  }
  for (const [key, field] of Object.entries(aliases)) declared.set(key.toLowerCase(), field);
  return declared;
}
