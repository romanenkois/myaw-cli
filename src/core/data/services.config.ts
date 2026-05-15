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

export const localPathToRoot: string = '/home/illya/GitHub/romanenkois/myaw-chat';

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
