import { provideErrorStateMatcher } from '@spartan-ng/brain/forms';

import { SubmitErrorStateMatcher } from './app/core/validation/submit-error-state-matcher';

/** 由 angular.json 的 test.options.providersFile 加载：单测的报错时机与应用一致，用例不逐个登记。 */
export default [provideErrorStateMatcher(SubmitErrorStateMatcher)];
