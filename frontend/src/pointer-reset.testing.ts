import { beforeAll } from 'vitest';

import { parkPointer } from './app/shared/utils/pointer.testing';

// 同一浏览器页面依次跑多个 spec 文件，Vitest 不重置物理指针：上一个文件停在哪，下一个文件渲染到那里的元素就收到悬停，
// 提示随即弹出并盖住旁边的控件，结果随文件执行顺序变化。同一文件里的用例自己移动过指针的，仍由用例调用 parkPointer()。
beforeAll(() => parkPointer());
