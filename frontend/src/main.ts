import { bootstrapApplication } from '@angular/platform-browser';

import { App } from './app/app';
import { appConfig } from './app/app.config';
import { dismissPreloader } from './app/shared/utils/preloader';

bootstrapApplication(App, appConfig)
  .then(dismissPreloader)
  .catch((err) => console.error(err));
