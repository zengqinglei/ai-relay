import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  model,
  signal,
} from '@angular/core';
import { TranslocoDirective } from '@jsverse/transloco';
import { BrnDialogState } from '@spartan-ng/brain/dialog';
import { HlmBadge } from '@spartan-ng/helm/badge';
import { HlmButton } from '@spartan-ng/helm/button';
import { HlmDialogImports } from '@spartan-ng/helm/dialog';
import { HlmFieldImports } from '@spartan-ng/helm/field';
import { HlmInput } from '@spartan-ng/helm/input';
import { HlmSpinner } from '@spartan-ng/helm/spinner';
import { firstValueFrom, Observable } from 'rxjs';

import {
  ServiceAccessManifestDto,
  ServiceAccessPreviewOutputDto,
} from '../../../../dtos/open-application.dto';

/**
 * 导入服务访问清单：选文件 → 预览（将新建、将对齐及字段差异、当前环境多出的项）→ 确认应用。
 * 文件不是合法 JSON 时就地提示、不发请求；清单本身的校验交给服务端。预览与应用由调用方提供，
 * 失败由调用方提示后以不发值完成，对话框停在原步骤。
 */
@Component({
  selector: 'app-service-access-import-dialog',
  // prettier-ignore
  imports: [
    HlmBadge,
    HlmButton,
    HlmInput,
    HlmSpinner,
    ...HlmDialogImports,
    ...HlmFieldImports,
    TranslocoDirective,
  ],
  templateUrl: './service-access-import-dialog.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ServiceAccessImportDialog {
  readonly visible = model(false);
  readonly previewAction =
    input.required<
      (manifest: ServiceAccessManifestDto) => Observable<ServiceAccessPreviewOutputDto>
    >();
  readonly importAction =
    input.required<(manifest: ServiceAccessManifestDto) => Observable<unknown>>();

  readonly fileInvalid = signal(false);
  readonly previewing = signal(false);
  readonly applying = signal(false);
  readonly manifest = signal<ServiceAccessManifestDto | null>(null);
  readonly preview = signal<ServiceAccessPreviewOutputDto | null>(null);
  readonly busy = computed(() => this.previewing() || this.applying());
  readonly hasChanges = computed(() => {
    const preview = this.preview();
    return !!preview && preview.created.length + preview.aligned.length > 0;
  });

  constructor() {
    // 每次打开都从选文件开始，不残留上次的清单
    effect(() => {
      if (this.visible()) this.backToFile();
    });
  }

  async onFileSelected(event: Event): Promise<void> {
    const picker = event.target as HTMLInputElement;
    const file = picker.files?.[0];
    if (!file || this.busy()) return;
    this.fileInvalid.set(false);
    let text: string;
    try {
      text = await file.text();
    } finally {
      // 清空选择：改好文件后再选同一个文件仍要触发 change
      picker.value = '';
    }
    let manifest: ServiceAccessManifestDto;
    try {
      manifest = JSON.parse(text) as ServiceAccessManifestDto;
    } catch {
      this.fileInvalid.set(true);
      return;
    }
    this.previewing.set(true);
    try {
      const preview = await firstValueFrom(this.previewAction()(manifest), {
        defaultValue: undefined,
      });
      if (preview) {
        this.manifest.set(manifest);
        this.preview.set(preview);
      }
    } finally {
      this.previewing.set(false);
    }
  }

  backToFile(): void {
    this.fileInvalid.set(false);
    this.manifest.set(null);
    this.preview.set(null);
  }

  async apply(): Promise<void> {
    const manifest = this.manifest();
    if (!manifest || this.busy()) return;
    this.applying.set(true);
    try {
      await firstValueFrom(this.importAction()(manifest), { defaultValue: undefined });
    } finally {
      this.applying.set(false);
    }
  }

  onDialogStateChange(state: BrnDialogState): void {
    this.visible.set(state === 'open');
  }
}
