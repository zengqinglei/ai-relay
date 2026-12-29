import { environmentBase, Environment } from './environment.base';

export const environment: Environment = {
  ...environmentBase,
  useHash: true,
  useMock: { enable: true, delay: 100, log: false },
  preview: true,
};
