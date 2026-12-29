import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideLayers, lucideShieldCheck, lucideUser, lucideUsers } from '@ng-icons/lucide';

import { LanguageSwitcher } from '../../../../core/components/language-switcher/language-switcher';
import { ThemeModeToggle } from '../../../../core/components/theme-mode-toggle/theme-mode-toggle';
import { Logo } from '../../../../shared/components/logo/logo';

/**
 * 认证页（登录、注册、强制启用两步验证、退出确认）共用的外壳：五五分栏，左栏是独立贴边的品牌面板
 * （标题、导语与亮点居中；lg 以下隐藏，品牌标识移到表单栏顶部），右栏是主题与语言切换和居中的表单。表单之外的补充信息投影到带
 * `authShellFooter` 属性的元素。
 */
@Component({
  selector: 'app-auth-shell',
  // prettier-ignore
  imports: [
    RouterLink,
    NgIcon,
    Logo,
    ThemeModeToggle,
    LanguageSwitcher,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideLayers, lucideShieldCheck, lucideUser, lucideUsers })],
  templateUrl: './auth-shell.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuthShell {
  /** 表单宽度：一般表单用 `default`；需要并排内容（如二维码与密钥）用 `wide`。 */
  readonly width = input<'default' | 'wide'>('default');
  /** 强制启用两步验证的受限会话写不了账户设置，那一页关掉语言切换器；主题只存本机，照常显示。 */
  readonly showLanguageSwitcher = input(true);
  protected readonly year = new Date().getFullYear();
  /** 品牌栏讲什么：登录等页面讲产品，注册页讲注册后能得到什么。 */
  readonly brand = input<'default' | 'register'>('default');
  /** 品牌栏文案的词条前缀与亮点。亮点只写不随模板参数变化的能力，任何裁剪形态下都成立。 */
  protected readonly copy = computed(() => {
    const prefix = this.brand() === 'register' ? 'account.brand.register' : 'account.brand';
    const highlights =
      this.brand() === 'register'
        ? [
            { icon: 'lucideShieldCheck', key: 'protection' },
            { icon: 'lucideUser', key: 'workspace' },
            { icon: 'lucideUsers', key: 'access' },
          ]
        : [
            { icon: 'lucideShieldCheck', key: 'security' },
            { icon: 'lucideUsers', key: 'access' },
            { icon: 'lucideLayers', key: 'fullStack' },
          ];
    return {
      headlineLead: `${prefix}.headlineLead`,
      headlineAccent: `${prefix}.headlineAccent`,
      subtitle: `${prefix}.subtitle`,
      highlights: highlights.map(({ icon, key }) => ({
        icon,
        title: `${prefix}.highlights.${key}.title`,
        description: `${prefix}.highlights.${key}.description`,
      })),
    };
  });
}
