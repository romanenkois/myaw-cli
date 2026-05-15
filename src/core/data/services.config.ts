import { resolve } from 'node:path';

export interface ServiceConfig {
  name: string;
  localPath: string;
  description?: string;
  url: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  autoStart?: boolean;
}

// Workspace root that holds the per-service repos (myaw-main-api, etc.).
// Override with MYAW_ROOT in .env; default is the parent of the CLI's cwd,
// which matches the canonical `<workspace>/myaw-cli` layout.
export const localPathToRoot: string = resolve(
  process.env.MYAW_ROOT ?? resolve(process.cwd(), '..'),
);

export const MAX_LOG_LINES = 5000;

export const servicesConfig: ServiceConfig[] = [
  {
    name: 'Main API',
    localPath: 'myaw-main-api',
    url: 'http://localhost:3000',
    command: 'npm',
    args: ['run', 'dev'],
  },
  // {
  //   name: 'Client',
  //   localPath: 'myaw-frontend',
  //   url: 'http://localhost:4200',
  //   command: 'ng',
  //   args: ['serve'],
  // },
];
