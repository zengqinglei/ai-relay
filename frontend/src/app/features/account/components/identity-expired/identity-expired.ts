import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TranslocoDirective } from '@jsverse/transloco';
import { NgIcon, provideIcons } from '@ng-icons/core';
import { lucideClock, lucideLogOut } from '@ng-icons/lucide';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmEmptyImports } from '@spartan-ng/helm/empty';
import { catchError, distinctUntilChanged, map, of, switchMap } from 'rxjs';

import { AccountService } from '../../services/account-service';

@Component({
  selector: 'app-identity-expired',
  // prettier-ignore
  imports: [
    NgIcon, HlmButton, RouterLink, ...HlmEmptyImports,
    TranslocoDirective,
  ],
  providers: [provideIcons({ lucideClock, lucideLogOut })],
  templateUrl: './identity-expired.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class IdentityExpired {
  private readonly route = inject(ActivatedRoute);
  private readonly account = inject(AccountService);
  protected readonly logout = this.route.snapshot.data['logout'] === true;
  protected readonly application = toSignal(
    this.route.queryParamMap.pipe(
      map((params) => params.get('client_id')),
      distinctUntilChanged(),
      switchMap((clientId) =>
        clientId
          ? this.account.getInteractionApplication(clientId).pipe(catchError(() => of(null)))
          : of(null),
      ),
    ),
    { initialValue: null },
  );
}
