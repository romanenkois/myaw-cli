export interface ServiceConfig {
  name: string;
  localPath: string;
  description?: string;
  url: string;
  commandToStart: string;
}

export const localPathToRoot: string = '/home/illya/GitHub/romanenkois/myaw-chat';

export const servicesConfig: ServiceConfig[] = [
  // {
  //   name: 'Client',
  //   localPath: './myaw-frontend',
  //   url: 'http://localhost:4200',
  //   commandToStart: 'ng serve'
  // },
  {
    name: 'Main API',
    localPath: 'myaw-main-api',
    url: 'http://localhost:3000',
    commandToStart: 'npm run dev'
  }
];
