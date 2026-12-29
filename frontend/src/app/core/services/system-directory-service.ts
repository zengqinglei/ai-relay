import { HttpClient } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';

import { SystemOutputDto } from '../../shared/dtos/system.dto';
import { FullPageNavigationService } from '../routing/full-page-navigation-service';
import { AuthService } from './auth-service';
import { LanguageService } from './language-service';
import { LayoutService } from './layout-service';

/** 品牌块与命令面板共用目录与跳转规则，目录随本人会话和语言重新读取。 */
@Injectable({ providedIn: 'root' })
export class SystemDirectoryService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);
  private readonly layout = inject(LayoutService);
  private readonly router = inject(Router);
  private readonly navigation = inject(FullPageNavigationService);
  private readonly language = inject(LanguageService);
  readonly systems = signal<readonly SystemOutputDto[]>([]);

  constructor() {
    effect((onCleanup) => {
      const user = this.auth.currentUser();
      this.language.activeLang();
      this.systems.set([]);
      if (!user) return;
      const subscription = untracked(() =>
        this.http.get<SystemOutputDto[]>('/api/v1/systems').subscribe({
          next: (systems) => this.systems.set(systems),
          error: () => this.systems.set([]),
        }),
      );
      onCleanup(() => subscription.unsubscribe());
    });
  }

  switchTo(system: SystemOutputDto): void {
    if (system.isCurrent) {
      void this.router.navigateByUrl(this.layout.homeRoute());
      return;
    }
    const target = system.homeUrl;
    this.navigation.assign(target);
  }
}
