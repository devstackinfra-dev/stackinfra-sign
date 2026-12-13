import type { OutboxEventHandler } from "./outbox.service";

const globalForOutboxRegistry = globalThis as unknown as {
  __stacksignOutboxRegistry?: Map<string, OutboxEventHandler>;
};

const registry: Map<string, OutboxEventHandler> =
  (globalForOutboxRegistry.__stacksignOutboxRegistry ??= new Map<string, OutboxEventHandler>());

export function registerOutboxHandler(eventType: string, handler: OutboxEventHandler): void {
  registry.set(eventType, handler);
}

export function getOutboxHandlers(): ReadonlyMap<string, OutboxEventHandler> {
  return registry;
}
