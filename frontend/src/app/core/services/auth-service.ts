import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, Injector, inject, signal } from '@angular/core';
import { Observable, defer, lastValueFrom, map, tap } from 'rxjs';

// prettier-ignore
import {
  PasskeyOptionsOutputDto,
  TwoFactorEmailCodeOutputDto,
  TwoFactorLoginInputDto,
  TwoFactorLoginOutputDto,
} from '../../shared/dtos/account-security.dto';
import { LoginInputDto, SessionLoginOutputDto, UserOutputDto } from '../../shared/dtos/auth.dto';
import { User } from '../../shared/models/user.model';
import { SILENT_AUTH } from '../interceptors/http-context-tokens';
import { FullPageNavigationService } from '../routing/full-page-navigation-service';
import { AccountPreferencesService, PreferenceRead } from './account-preferences-service';

@Injectable({ providedIn: 'root' })
export class AuthService {
  static readonly loginUrl = '/api/v1/auth/session-login';

  private readonly http = inject(HttpClient);
  private readonly fullPage = inject(FullPageNavigationService);
  // 按需取偏好服务：它依赖语言服务，构造期注入会经 HTTP 拦截器成环
  private readonly injector = inject(Injector);

  private readonly _currentUser = signal<User | null>(null);
  public readonly currentUser = this._currentUser.asReadonly();
  private _revision = 0;
  /** 最近一次 `loadUser()` 读到的偏好与发起时取的号，供随后建立会话时应用（见 `SessionContextService.establish`）。 */
  private _lastReadPreferences: PreferenceRead | null = null;

  /** 当前用户每写入或清空一次加一：后台读取据此判断发出之后是否已有更新的写入（见 `SessionContextService.revalidate`）。 */
  get revision(): number {
    return this._revision;
  }

  isAuthenticated(): boolean {
    return this._currentUser() !== null;
  }

  /** 账号密码登录；还要第二步时不下发会话，只写待完成登录的临时 Cookie 并返回可用方式。 */
  login(credentials: LoginInputDto): Observable<SessionLoginOutputDto> {
    return this.http.post<SessionLoginOutputDto>(AuthService.loginUrl, credentials);
  }

  // 错误按原样抛出：401（未登录）与服务故障（503/断网）由 StartupService 分别处理，
  // 吞掉异常会把认证服务故障误判成「未登录」。
  async initializeAuth(): Promise<void> {
    await lastValueFrom(this.loadUser());
  }

  loadUser(): Observable<UserOutputDto> {
    // 号在请求发出时取：之后到应用之间有写入成功或主体离开，这份 /me 就是旧的，不能覆盖写入结果
    return defer(() => {
      const ticket = this.injector.get(AccountPreferencesService).beginRead();
      return this.fetchUser().pipe(
        tap((user) => {
          this.setCurrentUser(user);
          this._lastReadPreferences = {
            ticket,
            read: {
              preferences: user.preferences ?? null,
              preferenceOverrides: user.preferenceOverrides ?? null,
            },
          };
        }),
      );
    });
  }

  /**
   * 最近一次 `loadUser()` 读到的偏好及其读取号。这里只留存不应用：应用偏好要动语言服务，而本服务在 HTTP 拦截器构造时
   * 就被注入，构造期依赖语言服务会成环。
   */
  lastReadPreferences(): PreferenceRead | null {
    return this._lastReadPreferences;
  }

  /**
   * 只取不应用：调用方确认主体没变之后再 {@link setCurrentUser}（见 `SessionContextService.revalidate`）。
   * @param silent 默认静默：启动与登录流里 /me 探测的 401 由 Guard（负责 returnUrl）与登录流各自本地处理，
   * 不触发 HTTP 拦截器的全局跳转。会话中途的重查传 `false`，401 由拦截器清会话并转去登录。
   */
  fetchUser(silent = true): Observable<UserOutputDto> {
    return this.http.get<UserOutputDto>('/api/v1/auth/me', {
      context: new HttpContext().set(SILENT_AUTH, silent),
    });
  }

  setCurrentUser(user: UserOutputDto): void {
    this._revision++;
    this._currentUser.set(new User(user));
  }

  /**
   * 清空认证数据。权限与设置的清理在 `SessionContextService.clear()`，非静默 401 与启动流都走那里。
   * 真实退出不调用它：之后整页离开，内存状态随页面重建，提前清空只会让离开前的页面先失去用户。
   */
  clearAuthData(): void {
    this._revision++;
    this._currentUser.set(null);
    this._lastReadPreferences = null;
  }

  logout(): void {
    this.endSessionAndGo('/auth/login');
  }

  /**
   * 退出后带着 `returnUrl` 回到登录页：确认身份只能靠重新登录时用（账号没有可出示的凭证，或本人用不了
   * 身份验证器）。待提交的修改与凭证都不进地址栏，回来后由本人重新发起。
   */
  signInAgain(returnUrl: string): void {
    this.endSessionAndGo(`/auth/login?returnUrl=${encodeURIComponent(returnUrl)}`);
  }

  /**
   * 二次验证：本人此刻能用的第二步方式（与登录第二步相同，含恢复码）。确认身份的对话框与 OIDC 二次验证页共用；
   * 开着第二步却一种都用不了时按登录的原因拒绝。
   */
  getStepUp(): Observable<TwoFactorLoginOutputDto> {
    return this.http.get<TwoFactorLoginOutputDto>('/api/v1/auth/step-up');
  }

  /** 二次验证：提交一种第二因子，通过后当前会话就地升为多因素，认证时刻改为此刻。 */
  completeStepUp(data: TwoFactorLoginInputDto): Observable<void> {
    return this.http.post('/api/v1/auth/step-up', data).pipe(map(() => undefined));
  }

  /** 二次验证：取用通行密钥验证的断言选项。 */
  beginStepUpPasskey(): Observable<PasskeyOptionsOutputDto> {
    return this.http.post<PasskeyOptionsOutputDto>('/api/v1/auth/step-up/passkey-options', {});
  }

  /** 二次验证：把验证码发到本人的邮箱。 */
  sendStepUpEmailCode(): Observable<TwoFactorEmailCodeOutputDto> {
    return this.http.post<TwoFactorEmailCodeOutputDto>('/api/v1/auth/step-up/email-code', {});
  }

  /**
   * 没有第二因子的账号用口令确认是本人：通过后刷新会话的认证时刻（仍是单因素）。失败计入登录锁定。
   */
  verifyPassword(password: string): Observable<void> {
    return this.http
      .post('/api/v1/auth/me/reauthentication/password', { password })
      .pipe(map(() => undefined));
  }

  /**
   * 结束会话后整页离开，失败也离开：留在原页面只会对着一个已经退出（或状态不明）的会话。
   * 请求在途时用户仍显示在页面上，内存状态随新页面重建；只先作废实时连接，旧主体的推送不再落到界面上。
   */
  private endSessionAndGo(target: string): void {
    this.http.post('/api/v1/auth/logout', {}).subscribe({
      next: () => this.fullPage.replace(target),
      error: () => this.fullPage.replace(target),
    });
  }
}
