import { afterNextRender, inject, Injector } from '@angular/core';
// prettier-ignore
import {
  FieldTree,
  FormField,
  submit,
  TreeValidationResult,
  ValidationError,
} from '@angular/forms/signals';
import { TranslocoService } from '@jsverse/transloco';
import { toast } from '@spartan-ng/brain/sonner';

import { focusFirstInvalid } from '../../shared/utils/form-focus';
import { mapFormErrors, silentFormFields } from '../errors/form-errors';
import { markFormSubmitted } from './submit-error-state-matcher';

/**
 * 错误文案把整个错误对象当翻译参数，Transloco 会对它做 JSON.stringify。原生控件的解析错误（数字框里只有
 * 「-」）带着 FormField 指令实例，内含循环引用，序列化会抛错；序列化时略去指令实例。
 * 放在表单共用的入口登记而不是应用启动配置，表单库不进首包。
 */
function omitFormFieldFromJson(): void {
  Object.defineProperty(FormField.prototype, 'toJSON', {
    configurable: true,
    value: () => undefined,
  });
}

/** 保持 Angular 提交状态覆盖真实异步动作，服务端错误挂载并渲染后再移焦点。 */
export function injectFormSubmission() {
  const injector = inject(Injector);
  omitFormFieldFromJson();
  const transloco = inject(TranslocoService);
  return async <T>(
    fields: FieldTree<T>,
    root: HTMLElement,
    action: () => Promise<TreeValidationResult>,
    report: (message: string, error?: unknown) => void = (message) => {
      toast.error(transloco.translate('common.requestError'), { description: message });
    },
    aliases: Readonly<Record<string, ValidationError.WithFieldTree['fieldTree']>> = {},
  ): Promise<boolean> => {
    const silent = silentFormFields(fields, aliases);
    markFormSubmitted(fields);
    let localInvalid = false;
    let requestFailed = false;
    const focus = () => afterNextRender(() => focusFirstInvalid(root), { injector });
    const success = await submit(fields, {
      onInvalid: () => {
        localInvalid = true;
        focus();
      },
      action: async () => {
        try {
          return await action();
        } catch (error) {
          // HTTP 错误在持有表单的一层回填；其余请求失败维持既有反馈通道。
          requestFailed = true;
          const fallback = transloco.translate('common.requestFailed');
          const result = mapFormErrors(error, fields, aliases, fallback, silent);
          if (result.message) report(result.message, error);
          return result.errors;
        }
      },
    });
    if (!success && !localInvalid) focus();
    return success && !requestFailed;
  };
}
