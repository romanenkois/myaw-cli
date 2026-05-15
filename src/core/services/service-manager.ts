import { servicesConfig } from '@data';
import { ServiceProcess } from './service-process';

class ServiceManager {
  private byName = new Map<string, ServiceProcess>();
  private order: string[] = [];

  constructor() {
    for (const cfg of servicesConfig) {
      this.byName.set(cfg.name, new ServiceProcess(cfg));
      this.order.push(cfg.name);
    }
  }

  list(): ServiceProcess[] {
    return this.order.map((n) => this.byName.get(n)!);
  }

  get(name: string): ServiceProcess | undefined {
    return this.byName.get(name);
  }

  start(name: string): void {
    this.byName.get(name)?.start();
  }

  async stop(name: string): Promise<void> {
    await this.byName.get(name)?.stop();
  }

  async restart(name: string): Promise<void> {
    await this.byName.get(name)?.restart();
  }

  clear(name: string): void {
    this.byName.get(name)?.clear();
  }

  startAll(): void {
    for (const p of this.list()) p.start();
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.list().map((p) => p.stop()));
  }

  async restartAll(): Promise<void> {
    await this.stopAll();
    this.startAll();
  }
}

export const serviceManager = new ServiceManager();
