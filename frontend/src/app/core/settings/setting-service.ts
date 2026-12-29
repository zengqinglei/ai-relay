import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

// prettier-ignore
import {
  SILENT_AUTH,
} from '../interceptors/http-context-tokens';
import { SettingScope } from './setting-groups';
// prettier-ignore
import {
  ExternalLoginStatusOutputDto,
  SetSettingInputDto,
  SettingOutputDto,
} from './setting.dto';

@Injectable({ providedIn: 'root' })
export class SettingService {
  private readonly http = inject(HttpClient);
  private readonly baseUrl = '/api/v1/settings';

  /** 读取当前生效的设置值。 */
  getSettings(silent = false): Observable<SettingOutputDto[]> {
    return this.http.get<SettingOutputDto[]>(this.baseUrl, {
      context: new HttpContext().set(SILENT_AUTH, silent),
    });
  }

  /** 写入当前用户自己的偏好。 */
  setForCurrentUser(data: SetSettingInputDto): Observable<void> {
    return this.http.put<void>(`${this.baseUrl}/current-user`, data);
  }

  /** 写入当前租户的默认值；与用户偏好分成两个端点，因为两者授权要求不同。 */
  setForCurrentTenant(data: SetSettingInputDto): Observable<void> {
    return this.http.put<void>(`${this.baseUrl}/current-tenant`, data);
  }

  /**
   * 设置页写入一行：按作用域选端点，设置分区不自己选。系统作用域里进程级设置（`allowsTenantScope` 为假）
   * 同样走当前租户端点：宿主上下文下"当前租户"就是宿主那一行。另设宿主写入端点的项目在这里按设置层级分流。
   */
  saveSetting(
    setting: SettingOutputDto,
    scope: SettingScope,
    value: string | null,
  ): Observable<void> {
    const data = { name: setting.name, value };
    return scope === 'account' ? this.setForCurrentUser(data) : this.setForCurrentTenant(data);
  }

  /**
   * 用当前生效的地址与认证头向遥测导出端点发一次空导出（宿主）。通过时无正文，不通过时以 422 返回原因码；
   * 纯探测，不留记录。
   */
  testTelemetryExport(): Observable<void> {
    return this.http.post<void>(`${this.baseUrl}/telemetry/test`, null);
  }

  /** 用当前生效的发信参数发一封测试邮件（宿主）。不通过时以 422 返回原因码；真实发信，记操作记录。 */
  sendTestEmail(input: { to: string }): Observable<void> {
    return this.http.post<void>(`${this.baseUrl}/email/test`, input);
  }

  /** 外部登录各提供方在本实例上的生效状态（宿主）。 */
  getExternalLoginStatus(): Observable<ExternalLoginStatusOutputDto> {
    return this.http.get<ExternalLoginStatusOutputDto>(`${this.baseUrl}/external-login/status`);
  }
}
