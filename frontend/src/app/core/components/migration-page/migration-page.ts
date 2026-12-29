import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { TranslocoDirective, translateSignal } from '@jsverse/transloco';
import { provideIcons } from '@ng-icons/core';
import { lucideLayers } from '@ng-icons/lucide';

import { ListEmpty } from '../../../shared/components/list-empty/list-empty';
import { LayoutService } from '../../services/layout-service';

@Component({
  selector: 'app-migration-page',
  imports: [TranslocoDirective, ListEmpty],
  providers: [provideIcons({ lucideLayers })],
  template: `<app-list-empty
    *transloco="let t"
    icon="lucideLayers"
    [title]="title()"
    [description]="t('layout.sidebar.migrating')"
  />`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MigrationPage {
  private readonly layout = inject(LayoutService);
  protected readonly title = translateSignal(
    `layout.sidebar.${inject(ActivatedRoute).snapshot.data['titleKey']}`,
  );
  constructor() {
    effect(() => this.layout.title.set(this.title()));
  }
}
