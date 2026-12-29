// @ts-check
import { readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';

import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';
import angular from 'angular-eslint';

import eslintConfigPrettier from 'eslint-config-prettier/flat';
import { createNodeResolver, importX } from 'eslint-plugin-import-x';
import unusedImports from 'eslint-plugin-unused-imports';

// 解析器返回真实路径，项目经符号链接打开时也要按真实路径比对
const projectRoot = realpathSync(import.meta.dirname);

// 显式解析器：方向检查与跨功能检查都按它解析出的真实文件判断，不看路径字符串
const resolver = createNodeResolver({
  extensions: ['.ts', '.mjs', '.js', '.json'],
  conditionNames: ['types', 'import', 'default'],
  tsconfig: { configFile: path.join(projectRoot, 'tsconfig.json') },
});

// 目录依赖方向，见 docs/standards/coding-frontend.md 第 2 节。功能目录按磁盘现状生成，新增功能自动纳入。
const app = 'src/app';
const features = readdirSync(path.join(projectRoot, app, 'features'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `${app}/features/${entry.name}`);
const assembly = ['app.ts', 'app.config.ts', 'app.interceptors.ts', 'app.routes.ts'].map(
  (file) => `${app}/${file}`,
);

/**
 * 生成 `import-x/no-restricted-paths` 的规则区。功能之间的引用由下方 `local/feature-boundaries` 检查。
 *
 * @param {{ mock: boolean }} restrict `mock`：是否禁止引用 `_mock`（测试文件放开）。
 */
function directionZones({ mock }) {
  const zone = (target, from, message) => ({ target, from, message });
  const mockFrom = mock ? ['_mock'] : [];
  return [
    zone(
      `${app}/core`,
      [`${app}/layout`, `${app}/features`, ...assembly, ...mockFrom],
      'core may depend only on core and shared.',
    ),
    zone(
      `${app}/layout`,
      [`${app}/features`, ...assembly, ...mockFrom],
      'layout may depend only on core, layout and shared.',
    ),
    zone(
      `${app}/shared`,
      [`${app}/core`, `${app}/layout`, `${app}/features`, ...assembly, ...mockFrom],
      'shared may depend only on shared.',
    ),
    ...features.map((feature) =>
      zone(
        feature,
        [`${app}/layout`, ...assembly, ...mockFrom],
        'A feature may depend only on core, shared and itself.',
      ),
    ),
    zone(
      '_mock',
      [`${app}/layout`, ...assembly],
      '_mock must not depend on layout or the application assembly.',
    ),
  ];
}

const featureRoots = features.map((feature) => path.join(projectRoot, feature) + path.sep);
const featureOf = (/** @type {string} */ file) =>
  featureRoots.find((root) => file.startsWith(root));
const routeLoaders = new Set(['loadComponent', 'loadChildren']);

/**
 * 动态导入是否直接位于路由文件里 `loadComponent`/`loadChildren` 的加载函数中，如
 * `loadComponent: () => import('...').then((m) => m.Page)`，或块体里 `return import(...)...`。
 * 加载函数内嵌套回调里的 `import()` 与其他位置的都不算懒加载路由。
 *
 * @param {any} node ImportExpression
 */
function isRouteLoader(node) {
  let current = node.parent;
  while (
    ['MemberExpression', 'CallExpression', 'AwaitExpression', 'ChainExpression'].includes(
      current?.type,
    )
  ) {
    current = current.parent;
  }
  if (current?.type === 'ReturnStatement' && current.parent?.type === 'BlockStatement') {
    current = current.parent.parent;
  }
  return (
    (current?.type === 'ArrowFunctionExpression' || current?.type === 'FunctionExpression') &&
    current.parent?.type === 'Property' &&
    routeLoaders.has(current.parent.key?.name)
  );
}

/** 功能之间不互相依赖；唯一例外是路由文件经 loadComponent/loadChildren 懒加载其他功能的页面。 */
const featureBoundaries = {
  meta: {
    type: 'problem',
    messages: {
      crossFeature:
        'A feature may not depend on another feature; move what features share into core or shared. Route files may lazy-load other features only through loadComponent/loadChildren.',
    },
    schema: [],
  },
  create(/** @type {any} */ context) {
    let filename = context.physicalFilename;
    try {
      filename = realpathSync(filename);
    } catch {
      // 标准输入等没有磁盘文件的情形按原路径比对
    }
    const own = featureOf(filename);
    if (!own) return {};
    const isRoutes = filename.endsWith('.routes.ts');
    const check = (/** @type {any} */ node, /** @type {any} */ source) => {
      // 非字符串字面量的 import() 由 no-restricted-syntax 拦截；不带 from 的 export 没有 source
      if (source?.type !== 'Literal' || typeof source.value !== 'string') return;
      const resolved = resolver.resolve(source.value, filename);
      const target = resolved.found && resolved.path ? featureOf(resolved.path) : undefined;
      if (!target || target === own) return;
      if (isRoutes && node.type === 'ImportExpression' && isRouteLoader(node)) return;
      context.report({ node: source, messageId: 'crossFeature' });
    };
    return {
      ImportDeclaration: (/** @type {any} */ node) => check(node, node.source),
      ExportNamedDeclaration: (/** @type {any} */ node) => check(node, node.source),
      ExportAllDeclaration: (/** @type {any} */ node) => check(node, node.source),
      ImportExpression: (/** @type {any} */ node) => check(node, node.source),
    };
  },
};

const httpStatusOperators = new Set(['===', '!==', '==', '!=']);

/**
 * 页面按稳定 `code` 分支，不按单个 HTTP 状态码（coding-frontend.md 第 6 节）。拦截 `.status` 与
 * 100–599 的数字或 `HttpStatusCode.*` 的相等比较、`switch (x.status)` 的同类 `case` 与
 * `[409, …].includes(x.status)`；`status === 0`（网络不可达）与区间判断不算单个状态码。
 */
const noStatusCodeBranch = {
  meta: {
    type: 'problem',
    messages: {
      statusBranch:
        'Branch on the stable error code (ApplicationHttpError.code with API_ERROR_CODES), not on a single HTTP status code.',
    },
    schema: [],
  },
  create(/** @type {any} */ context) {
    const unwrap = (/** @type {any} */ node) =>
      node?.type === 'ChainExpression' ? node.expression : node;
    const isStatus = (/** @type {any} */ node) => {
      const target = unwrap(node);
      return (
        target?.type === 'MemberExpression' && !target.computed && target.property.name === 'status'
      );
    };
    const isStatusCode = (/** @type {any} */ node) => {
      const target = unwrap(node);
      if (target?.type === 'Literal') {
        return typeof target.value === 'number' && target.value >= 100 && target.value <= 599;
      }
      return (
        target?.type === 'MemberExpression' &&
        target.object.type === 'Identifier' &&
        target.object.name === 'HttpStatusCode'
      );
    };
    const report = (/** @type {any} */ node) => context.report({ node, messageId: 'statusBranch' });
    return {
      BinaryExpression(/** @type {any} */ node) {
        if (!httpStatusOperators.has(node.operator)) return;
        if (
          (isStatus(node.left) && isStatusCode(node.right)) ||
          (isStatus(node.right) && isStatusCode(node.left))
        ) {
          report(node);
        }
      },
      SwitchCase(/** @type {any} */ node) {
        if (node.test && isStatusCode(node.test) && isStatus(node.parent.discriminant)) {
          report(node);
        }
      },
      CallExpression(/** @type {any} */ node) {
        const callee = unwrap(node.callee);
        if (
          callee?.type === 'MemberExpression' &&
          callee.property.name === 'includes' &&
          callee.object.type === 'ArrayExpression' &&
          callee.object.elements.some(isStatusCode) &&
          isStatus(node.arguments[0])
        ) {
          report(node);
        }
      },
    };
  },
};

// 导入路径一律写成普通字符串字面量：模板字符串与表达式不经 import-x 解析，方向与存在性都检查不到
const importPathSyntax = {
  selector: "ImportExpression[source.type!='Literal']",
  message: 'Write import() paths as plain string literals so they can be resolved and checked.',
};

// API 契约类型只放 `{name}.dto.ts`（coding-frontend.md 第 3、4 节）；`*.dto.ts` 自身由后面的配置块放开
const dtoOutsideDtoFileSyntax = {
  selector:
    ':matches(TSInterfaceDeclaration, TSTypeAliasDeclaration, ClassDeclaration, TSEnumDeclaration)[id.name=/Dto$/]',
  message: 'Declare API contract types (*Dto) in a {name}.dto.ts file under dtos/.',
};

const formsRestriction = {
  name: '@angular/forms',
  importNames: ['FormsModule', 'ReactiveFormsModule', 'NgModel', 'NgForm', 'NgControl'],
  message:
    'Use Angular Signal Forms (@angular/forms/signals); FormsModule/ReactiveFormsModule/ngModel are not allowed.',
};

// 浏览器标签页标题由根组件统一合成（frontend-navigation.md 第 2 节），页面只设 LayoutService.title
const titleRestriction = {
  name: '@angular/platform-browser',
  importNames: ['Title'],
  message:
    'Set LayoutService.title instead; only the root component (app.ts) composes the browser title through Title.',
};

/*
 * 模板类名档位（frontend-ui.md 第 2.2、2.6 节）。只检查静态 `class="…"` 与 `[class.xxx]` 的类名；
 * 已知边界：`[class]`/`[ngClass]` 绑定的表达式与带插值的 `class="a {{b}}"` 不在覆盖内，留给评审；
 * TS 字符串（host、cva）只查字号与左右方向，见 typescriptClassSyntax。具体色板只拦带色阶的色名与十六进制
 * 任意值，`black`/`white` 不带色阶，图像遮罩与二维码底色两类例外因此天然放过；`ng-icon`、
 * `hlm-spinner` 上的 `text-*` 是图标尺寸。
 */
const classToken = String.raw`(^|\s)([^\s]*:)?`;
const paletteUtilities =
  'bg|text|border(-[xytrblse])?|ring|ring-offset|outline|fill|stroke|from|via|to|decoration|divide|shadow|accent|caret|placeholder';
const paletteHues =
  'slate|gray|zinc|neutral|stone|mauve|olive|mist|taupe|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
/** 静态 class 属性或 `[class.xxx]` 绑定的类名命中 `pattern`（esquery 正则，不得含 `/`）。 */
const classMatching = (/** @type {string} */ pattern) =>
  `:matches(TextAttribute[name='class'][value=/${pattern}/], BoundAttribute[name=/${pattern}/])`;

/** 左右方向的物理类名。`left-1/2`、`left-full` 配合 `-translate-x-*` 居中或贴边，换成逻辑方向反而错位，保留。 */
const physicalDirectionClass = String.raw`${classToken}!?-?((m|p|scroll-m|scroll-p)[lr]-|(left|right)-(?!1\x2f2|full)|border-[lr](-|!|\s|$)|rounded-([lr]|[tb][lr])(-|!|\s|$)|(text|float|clear)-(left|right)(!|\s|$))`;
const physicalDirectionMessage =
  'Use logical direction classes (ms-/me-/ps-/pe-/start-/end-/border-s/border-e/rounded-s/rounded-e/text-start/text-end) instead of left/right.';

/** 不在字号档位里的命名字号；两类例外按文件登记在配置末尾，见 fontSizeExceptions。 */
const offTierSizes = 'lg|xl|[4-9]xl';
const fontSizeClass = (/** @type {string} */ sizes) =>
  String.raw`${classToken}!?text-(${sizes})(\x2f|!|\s|$)`;
const arbitraryFontSizeClass = String.raw`${classToken}!?text-(\[([0-9.]|length:|calc\(|clamp\(|min\(|max\()|\(length:)`;
const fontSizeMessage =
  'Use the font-size tiers (text-xs/sm/base/2xl/3xl); other sizes are only for ng-icon and hlm-spinner.';
const templateClassSyntax = (/** @type {string} */ sizes) => [
  {
    selector: classMatching(String.raw`${classToken}-?space-[xy]-`),
    message: 'Separate siblings with flex/grid + gap-* instead of space-x-*/space-y-*.',
  },
  {
    selector: classMatching(String.raw`${classToken}font-(bold|extrabold|black)(\s|$)`),
    message: 'Use font weights 400/500/600 only (font-normal/font-medium/font-semibold).',
  },
  {
    selector: classMatching(
      String.raw`${classToken}(${paletteUtilities})-(${paletteHues})-(50|[1-9]00|950)(?![0-9])`,
    ),
    message:
      'Use semantic theme tokens (primary, muted, destructive, …) instead of palette colors.',
  },
  {
    selector: classMatching(String.raw`-\[#[0-9a-fA-F]{3,8}\]`),
    message: 'Use semantic theme tokens instead of hex color values.',
  },
  {
    selector: `:not(Element[name=/^(ng-icon|hlm-spinner)$/]) > ${classMatching(`(${fontSizeClass(sizes)}|${arbitraryFontSizeClass})`)}`,
    message: fontSizeMessage,
  },
  { selector: classMatching(physicalDirectionClass), message: physicalDirectionMessage },
];

/** 字号例外（frontend-ui.md 第 2.6 节）：`sizes` 是该处仍然禁止的命名字号，任意值一律禁止。 */
const fontSizeExceptions = [
  {
    // 营销页可用 text-4xl 到 text-6xl 的展示字号
    files: [
      'src/app/features/public/components/landing/landing.html',
      'src/app/features/account/components/auth-shell/auth-shell.html',
    ],
    sizes: 'lg|xl|[7-9]xl',
  },
  {
    // 确认框标题沿用 Spartan 官方的 text-lg
    files: [
      'src/app/core/feedback/confirm-dialog.ts/*.html',
      'src/app/features/platform/components/distributed-events/widgets/distributed-event-recovery-confirm/distributed-event-recovery-confirm.ts/*.html',
    ],
    sizes: 'xl|[4-9]xl',
  },
];

/** TS 字符串里的类名（host、cva、返回类名的函数）；内联模板由模板规则检查，这里跳过。 */
const typescriptClassSyntax = ['Literal[value=', 'TemplateElement[value.raw='].flatMap(
  (literal) => [
    {
      selector: `${literal}/${fontSizeClass(offTierSizes)}|${arbitraryFontSizeClass}/]:not(Property[key.name='template'] *)`,
      message: fontSizeMessage,
    },
    {
      selector: `${literal}/${physicalDirectionClass}/]:not(Property[key.name='template'] *)`,
      message: physicalDirectionMessage,
    },
  ],
);

/*
 * 加载态（frontend-ui.md 第 1 节）：首次加载用骨架占位，hlm-spinner 只放在按钮、链接按钮与菜单项里
 * （模板里都是 button / a）。单独成规则，例外在元素上一行局部关闭本规则
 * （`<!-- eslint-disable-next-line local/spinner-placement -->`），不按文件豁免、不连带类名检查。
 */
const spinnerPlacement = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      placement:
        'Use a skeleton for first loads; hlm-spinner belongs inside a button, link button or menu item (frontend-ui.md §1).',
    },
  },
  create(context) {
    return {
      "Element[name='hlm-spinner']:not(Element[name=/^(button|a)$/] Element[name='hlm-spinner'])"(
        node,
      ) {
        context.report({ node, messageId: 'placement' });
      },
    };
  },
};

/*
 * 图标按钮（frontend-ui.md 第 2.5 节）：静态 `size="icon…"` 的 `hlmBtn` / `hlmInputGroupButton` 要有
 * 可访问名称（`aria-label` 或子元素里的 `sr-only` 文字）和 `hlmTooltip`，悬停与键盘聚焦都能看到含义。
 * 三类按钮含义是通行约定、状态本身可见，只要求名称、不要求 Tooltip，判定集中在下表，不按文件豁免。
 * libs/ui 是 Spartan 生成代码（输入框内的清除、日历、下拉按钮与内置关闭），按官方原样维护，不在本规则范围。
 */
const iconButtonTooltipExceptions = [
  // 弹窗与抽屉的关闭 ×：Helm 的 hlmDialogClose / hlmSheetClose，以及 app-dialog-close 调 requestClose() 的按钮
  (/** @type {any} */ node) =>
    hasAttribute(node, 'hlmDialogClose') ||
    hasAttribute(node, 'hlmSheetClose') ||
    (node.outputs ?? []).some(
      (/** @type {any} */ output) =>
        output.name === 'click' && /^\s*requestClose\(\)\s*$/.test(output.handler?.source ?? ''),
    ),
  // 口令显隐：图标在 lucideEye / lucideEyeOff 之间切换
  (/** @type {any} */ node) =>
    descendants(node).some(
      (/** @type {any} */ child) =>
        child.name === 'ng-icon' &&
        (child.inputs ?? []).some(
          (/** @type {any} */ input) =>
            input.name === 'name' && /lucideEye/.test(input.value?.source ?? ''),
        ),
    ),
  // 行展开箭头：绑定了 [attr.aria-expanded] 且图标是 lucideChevron…；菜单、浮层等其他展开入口仍要 Tooltip
  (/** @type {any} */ node) =>
    hasAttribute(node, 'aria-expanded') &&
    descendants(node).some(
      (/** @type {any} */ child) =>
        child.name === 'ng-icon' &&
        (child.attributes ?? []).some(
          (/** @type {any} */ attribute) =>
            attribute.name === 'name' && /^lucideChevron/.test(attribute.value ?? ''),
        ),
    ),
];

/** 静态属性或绑定（`[x]`、`[attr.x]`）里有名为 `name` 的项。 */
function hasAttribute(/** @type {any} */ node, /** @type {string} */ name) {
  return [...(node.attributes ?? []), ...(node.inputs ?? [])].some(
    (/** @type {any} */ attribute) => attribute.name === name,
  );
}

/** 元素的全部后代元素（穿过 @if/@for 等控制流块）。 */
function descendants(/** @type {any} */ node) {
  /** @type {any[]} */
  const found = [];
  const visit = (/** @type {any} */ current) => {
    for (const key of ['children', 'branches', 'cases']) {
      for (const child of current?.[key] ?? []) {
        if (child.name !== undefined && Array.isArray(child.attributes)) found.push(child);
        visit(child);
      }
    }
    if (current?.empty) visit(current.empty);
  };
  visit(node);
  return found;
}

const iconButtonTooltip = {
  meta: {
    type: 'suggestion',
    schema: [],
    messages: {
      label:
        'Give icon buttons an accessible name: aria-label (static, [attr.aria-label] or [aria-label]) or sr-only text (frontend-ui.md §2.5).',
      tooltip:
        'Give icon buttons an hlmTooltip so the meaning shows on hover and keyboard focus; only dialog close, password visibility and row expand buttons are exempt (frontend-ui.md §2.5).',
    },
  },
  create(context) {
    return {
      'Element, Element$1'(node) {
        const button = hasAttribute(node, 'hlmBtn') || hasAttribute(node, 'hlmInputGroupButton');
        const size = (node.attributes ?? []).find(
          (/** @type {any} */ attribute) => attribute.name === 'size',
        );
        if (!button || !/^icon(-|$)/.test(size?.value ?? '')) return;
        const named =
          hasAttribute(node, 'aria-label') ||
          descendants(node).some((child) =>
            (child.attributes ?? []).some(
              (/** @type {any} */ attribute) =>
                attribute.name === 'class' && /(^|\s)sr-only(\s|$)/.test(attribute.value),
            ),
          );
        if (!named) context.report({ node, messageId: 'label' });
        if (
          !hasAttribute(node, 'hlmTooltip') &&
          !iconButtonTooltipExceptions.some((exempt) => exempt(node))
        ) {
          context.report({ node, messageId: 'tooltip' });
        }
      },
    };
  },
};

/** 提交按钮保持可点，字段错误由提交入口统一展示。 */
const noInvalidDisabled = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      invalid: 'Do not disable submit buttons based on valid()/invalid(); validate on submission.',
    },
  },
  create(context) {
    return {
      'Element, Element$1'(node) {
        const submit =
          node.name === 'button' ||
          node.attributes?.some(
            (attribute) => attribute.name === 'type' && attribute.value === 'submit',
          );
        if (!submit) return;
        for (const input of node.inputs ?? []) {
          if (
            input.name === 'disabled' &&
            /\b(?:invalid|valid)\s*\(\s*\)/.test(input.value?.source ?? '')
          ) {
            context.report({ node: input, messageId: 'invalid' });
          }
        }
      },
    };
  },
};

const tests = ['**/*.spec.ts', '**/*.testing.ts'];

export default defineConfig(
  globalIgnores(['.angular/**', 'coverage/**', 'dist/**']),
  {
    files: ['**/*.ts'],
    plugins: {
      'import-x': importX,
      local: {
        rules: {
          'feature-boundaries': featureBoundaries,
          'no-status-code-branch': noStatusCodeBranch,
        },
      },
      'unused-imports': unusedImports,
    },
    settings: {
      // libs/ui 经 tsconfig paths 以 @spartan-ng/helm/* 引用，排序上与 npm 包同组
      'import-x/external-module-folders': ['node_modules', 'libs/ui'],
      // 显式解析器：解析不到的路径会被方向检查静默放过，所以同时开启 no-unresolved
      'import-x/resolver-next': [resolver],
    },
    extends: [
      eslint.configs.recommended,
      ...tseslint.configs.recommended,
      ...tseslint.configs.stylistic,
      ...angular.configs.tsRecommended,
      eslintConfigPrettier,
    ],
    processor: angular.processInlineTemplates,
    rules: {
      '@angular-eslint/component-selector': [
        'error',
        { type: 'element', prefix: 'app', style: 'kebab-case' },
      ],
      '@angular-eslint/directive-selector': [
        'error',
        { type: 'attribute', prefix: 'app', style: 'camelCase' },
      ],
      '@angular-eslint/no-pipe-impure': 'error',
      // 推荐集已含以下两条；显式登记，推荐集调整时闸门不随之静默消失。Angular 22 起 OnPush 是默认策略，
      // 规则拦的是显式退回 Eager/Default，不要求逐个组件写出 OnPush
      '@angular-eslint/prefer-inject': 'error',
      '@angular-eslint/prefer-on-push-component-change-detection': [
        'error',
        { allowExplicitOnPush: true },
      ],
      '@angular-eslint/prefer-output-readonly': 'error',
      '@typescript-eslint/no-unused-vars': 'off',
      'import-x/no-duplicates': 'error',
      'import-x/no-restricted-paths': [
        'error',
        { basePath: projectRoot, zones: directionZones({ mock: true }) },
      ],
      'import-x/no-unassigned-import': 'error',
      'import-x/no-unresolved': 'error',
      'import-x/order': [
        'error',
        {
          alphabetize: { order: 'asc' },
          'newlines-between': 'always',
          groups: ['builtin', 'external', 'internal', ['parent', 'sibling', 'index'], 'type'],
        },
      ],
      'local/feature-boundaries': 'error',
      'local/no-status-code-branch': 'error',
      'no-restricted-imports': ['error', { paths: [formsRestriction, titleRestriction] }],
      'unused-imports/no-unused-imports': 'error',
      'unused-imports/no-unused-vars': [
        'error',
        { vars: 'all', varsIgnorePattern: '^_', args: 'after-used', argsIgnorePattern: '^_' },
      ],
      'prefer-template': 'error',
      'no-restricted-syntax': [
        'error',
        importPathSyntax,
        dtoOutsideDtoFileSyntax,
        ...typescriptClassSyntax,
      ],
    },
  },
  {
    files: ['**/*.dto.ts'],
    rules: {
      'no-restricted-syntax': ['error', importPathSyntax],
    },
  },
  {
    // 根组件负责合成浏览器标题，它的 spec 要注入 Title 断言结果
    files: ['src/app/app.ts', 'src/app/app.spec.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: [formsRestriction] }],
    },
  },
  {
    // 认证处置（401 跳转、受限会话的 403）与启动时的未登录判定属于协议层，按状态码分支
    files: ['src/app/core/interceptors/**/*.ts', 'src/app/core/services/startup-service.ts'],
    rules: {
      'local/no-status-code-branch': 'off',
    },
  },
  {
    files: tests,
    rules: {
      'import-x/no-restricted-paths': [
        'error',
        { basePath: projectRoot, zones: directionZones({ mock: false }) },
      ],
    },
  },
  {
    files: ['src/**/*.spec.ts', '_mock/**/*.spec.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        importPathSyntax,
        dtoOutsideDtoFileSyntax,
        {
          selector: "CallExpression[callee.property.name='getAnimations']",
          message: 'CSS motion is disabled in unit tests. See docs/standards/testing.md.',
        },
      ],
    },
  },
  {
    files: ['src/motion.spec.ts'],
    rules: {
      'no-restricted-syntax': ['error', importPathSyntax, dtoOutsideDtoFileSyntax],
    },
  },
  {
    files: ['_mock/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    files: ['**/*.html'],
    extends: [...angular.configs.templateRecommended, ...angular.configs.templateAccessibility],
    plugins: {
      local: {
        rules: {
          'icon-button-tooltip': iconButtonTooltip,
          'no-invalid-disabled': noInvalidDisabled,
          'spinner-placement': spinnerPlacement,
        },
      },
    },
    rules: {
      // 模板里 `== null` 同时判 null 与 undefined，保留；其余一律全等
      '@angular-eslint/template/eqeqeq': ['error', { allowNullOrUndefined: true }],
      'no-restricted-syntax': ['error', ...templateClassSyntax(offTierSizes)],
      'local/icon-button-tooltip': 'error',
      'local/no-invalid-disabled': 'error',
      'local/spinner-placement': 'error',
    },
  },
  ...fontSizeExceptions.map(({ files, sizes }) => ({
    files,
    rules: {
      'no-restricted-syntax': /** @type {any} */ (['error', ...templateClassSyntax(sizes)]),
    },
  })),
  {
    // Spartan 生成代码按官方原样维护，见 iconButtonTooltip 的说明；spec 的内联模板是测量与交互夹具，不是界面
    files: ['libs/ui/**/*.html', '**/*.spec.ts/*.html'],
    rules: {
      'local/icon-button-tooltip': 'off',
    },
  },
);
