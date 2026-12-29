import { ChangeDetectionStrategy, Component, effect, inject } from '@angular/core';
import { TranslocoDirective, translateSignal } from '@jsverse/transloco';

import { LayoutService } from '../../../../core/services/layout-service';

@Component({
  selector: 'app-workspace-placeholder',
  standalone: true,
  imports: [TranslocoDirective],
  templateUrl: './workspace-placeholder.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WorkspacePlaceholder {
  constructor() {
    const layoutService = inject(LayoutService);
    const title = translateSignal('workspace.placeholder.title', {}, { scope: 'workspace' });
    effect(() => layoutService.title.set(title()));
  }
}
